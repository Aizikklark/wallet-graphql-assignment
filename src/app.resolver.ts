import {
  Args,
  Int,
  Mutation,
  Parent,
  Query,
  ResolveField,
  Resolver,
} from '@nestjs/graphql';
import { GraphQLError } from 'graphql';
import { Prisma } from './generated/prisma/client.js';
import { PrismaService } from './prisma/prisma.service.js';
import {
  MonthlyStats,
  WalletAccount,
  WalletTransaction,
  WalletUser,
} from './wallet.types.js';

@Resolver(() => WalletUser)
export class AppResolver {
  constructor(private readonly prisma: PrismaService) {}

  @Query(() => String)
  ping(): string {
    return 'pong';
  }

  @Query(() => WalletUser, { nullable: true })
  async user(
    @Args('name', { type: () => String }) name: string,
  ): Promise<WalletUser | null> {
    const user = await this.prisma.user.findFirst({
      where: { name },
      select: {
        id: true,
        name: true,
        accounts: {
          orderBy: { id: 'asc' },
          select: {
            id: true,
            currency: true,
            incoming: {
              where: { status: 'COMPLETED' },
              select: { amount: true },
            },
            outgoing: {
              where: { status: { in: ['COMPLETED', 'HELD'] } },
              select: {
                amount: true,
                status: true,
                accountFromId: true,
                accountToId: true,
                children: {
                  where: { status: { in: ['COMPLETED', 'FAILED'] } },
                  select: {
                    accountFromId: true,
                    accountToId: true,
                  },
                },
              },
            },
          },
        },
      },
    });

    if (!user) {
      return null;
    }

    return {
      id: user.id,
      name: user.name,
      accounts: user.accounts.map(({ id, currency, incoming, outgoing }) => {
        const credited = incoming.reduce(
          (total, { amount }) => total.plus(amount),
          new Prisma.Decimal(0),
        );

        const balance = outgoing
          .filter(({ status }) => status === 'COMPLETED')
          .reduce((total, { amount }) => total.minus(amount), credited);

        const activeHolds = outgoing.filter(
          (entry) =>
            entry.status === 'HELD' &&
            !entry.children.some(
              (child) =>
                child.accountFromId === entry.accountFromId &&
                child.accountToId === entry.accountToId,
            ),
        );

        const available = activeHolds.reduce(
          (total, { amount }) => total.minus(amount),
          balance,
        );

        return {
          id,
          currency,
          balance: balance.toFixed(2),
          available: available.toFixed(2),
        };
      }),
    };
  }

  @ResolveField(() => [MonthlyStats])
  monthlyStats(@Parent() user: WalletUser): Promise<MonthlyStats[]> {
    return this.prisma.$queryRaw<MonthlyStats[]>`
      WITH cash_flow AS (
        SELECT
          to_char(t.created_at AT TIME ZONE 'UTC', 'YYYY-MM') AS month,
          CASE
            WHEN src.user_id = ${user.id} THEN src.currency
            ELSE dst.currency
          END AS currency,
          CASE WHEN dst.user_id = ${user.id} THEN t.amount ELSE 0 END AS income,
          CASE WHEN src.user_id = ${user.id} THEN t.amount ELSE 0 END AS expense
        FROM transactions t
        LEFT JOIN accounts src ON src.id = t.account_from
        LEFT JOIN accounts dst ON dst.id = t.account_to
        WHERE t.status = 'COMPLETED'
          AND (src.user_id = ${user.id} OR dst.user_id = ${user.id})
          AND (
            src.user_id IS DISTINCT FROM ${user.id}
            OR dst.user_id IS DISTINCT FROM ${user.id}
          )
      )
      SELECT
        month,
        currency,
        sum(income)::numeric(40, 2)::text AS income,
        sum(expense)::numeric(40, 2)::text AS expense,
        count(*)::int AS count
      FROM cash_flow
      GROUP BY month, currency
      ORDER BY month, currency
    `;
  }

  @Mutation(() => WalletTransaction)
  deposit(
    @Args('accountId', { type: () => Int }) accountId: number,
    @Args('amount', { type: () => String }) amount: string,
    @Args('requestKey', { type: () => String }) requestKey: string,
  ): Promise<WalletTransaction> {
    return this.move(null, accountId, amount, requestKey);
  }

  @Mutation(() => WalletTransaction)
  withdraw(
    @Args('accountId', { type: () => Int }) accountId: number,
    @Args('amount', { type: () => String }) amount: string,
    @Args('requestKey', { type: () => String }) requestKey: string,
  ): Promise<WalletTransaction> {
    return this.move(accountId, null, amount, requestKey);
  }

  @Mutation(() => WalletTransaction)
  transfer(
    @Args('fromAccountId', { type: () => Int }) fromAccountId: number,
    @Args('toAccountId', { type: () => Int }) toAccountId: number,
    @Args('amount', { type: () => String }) amount: string,
    @Args('requestKey', { type: () => String }) requestKey: string,
  ): Promise<WalletTransaction> {
    if (fromAccountId === toAccountId) {
      throw new GraphQLError('Transfer requires two different accounts.');
    }

    return this.move(fromAccountId, toAccountId, amount, requestKey);
  }

  private async move(
    fromId: number | null,
    toId: number | null,
    inputAmount: string,
    requestKey: string,
  ): Promise<WalletTransaction> {
    if (!/^[0-9]{1,16}(\.[0-9]{1,2})?$/.test(inputAmount)) {
      throw new GraphQLError('Amount must have up to two decimal places.');
    }

    const amount = new Prisma.Decimal(inputAmount);

    if (amount.lte(0) || !/^[a-zA-Z0-9_-]{1,128}$/.test(requestKey)) {
      throw new GraphQLError('Invalid amount or request key.');
    }

    const accountIds = [fromId, toId].filter((id): id is number => id !== null);

    return this.prisma.$transaction(
      async (tx) => {
        await tx.$queryRaw`
          SELECT 1 AS locked
          FROM pg_advisory_xact_lock(hashtextextended(${requestKey}, 0))
        `;

        const existing = await tx.transaction.findUnique({
          where: { requestKey },
        });

        if (existing) {
          if (
            existing.accountFromId !== fromId ||
            existing.accountToId !== toId ||
            !existing.amount.eq(amount)
          ) {
            throw new GraphQLError(
              'Request key already used for another operation.',
            );
          }

          return {
            amount: existing.amount.toFixed(2),
            createdAt: existing.createdAt,
          };
        }

        const accounts = await tx.$queryRaw<{ id: number; currency: string }[]>`
        SELECT id, currency
        FROM accounts
        WHERE id IN (${Prisma.join(accountIds)})
        ORDER BY id
        FOR UPDATE
        `;

        if (accounts.length !== accountIds.length) {
          throw new GraphQLError('Account not found.');
        }

        if (
          accounts.length === 2 &&
          accounts[0].currency !== accounts[1].currency
        ) {
          throw new GraphQLError(
            'Transfer requires accounts in the same currency.',
          );
        }

        if (fromId !== null) {
          const [{ available }] = await tx.$queryRaw<
            { available: Prisma.Decimal }[]
          >`
            SELECT COALESCE(SUM(
              CASE
                WHEN t.status = 'COMPLETED' THEN
                  (CASE WHEN t.account_to = ${fromId} THEN t.amount ELSE 0 END)
                  - (CASE WHEN t.account_from = ${fromId} THEN t.amount ELSE 0 END)
                WHEN t.status = 'HELD' AND t.account_from = ${fromId}
                  AND NOT EXISTS (
                    SELECT 1
                    FROM transactions child
                    WHERE child.parent_id = t.id
                      AND child.status IN ('COMPLETED', 'FAILED')
                      AND child.account_from IS NOT DISTINCT FROM t.account_from
                      AND child.account_to IS NOT DISTINCT FROM t.account_to
                  )
                  THEN -t.amount
                ELSE 0
              END
            ), 0) AS available
            FROM transactions t
            WHERE t.account_from = ${fromId} OR t.account_to = ${fromId}
          `;

          if (available.lt(amount)) {
            throw new GraphQLError('Insufficient available funds.');
          }
        }

        const entry = await tx.transaction.create({
          data: {
            accountFromId: fromId,
            accountToId: toId,
            amount,
            requestKey,
            status: 'COMPLETED',
          },
        });

        return {
          amount: entry.amount.toFixed(2),
          createdAt: entry.createdAt,
        };
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted },
    );
  }
}

@Resolver(() => WalletAccount)
export class WalletAccountResolver {
  constructor(private readonly prisma: PrismaService) {}

  @ResolveField(() => [WalletTransaction])
  async transactions(
    @Parent() account: WalletAccount,
  ): Promise<WalletTransaction[]> {
    const rows = await this.prisma.transaction.findMany({
      where: {
        OR: [{ accountFromId: account.id }, { accountToId: account.id }],
      },
      select: { amount: true, createdAt: true },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });

    return rows.map(({ amount, createdAt }) => ({
      amount: amount.toFixed(2),
      createdAt,
    }));
  }
}
