# Decisions

Design decisions and verification notes for the wallet API.

## Money type

Chosen: PostgreSQL `NUMERIC(18,2)`, Prisma `Decimal`, and GraphQL strings with two decimal places.

Fixed-scale decimals preserve exact cents when balances are summed or checked. The seeded deposits of 0.10 and 0.20 add up to exactly 0.30. A GraphQL Float would represent the result as a JSON number such as 0.3, and binary floating-point arithmetic can produce values such as 0.30000000000000004.

## Primary keys and seed data

Chosen: `SERIAL` IDs with the transaction sequence synchronized to the maximum seeded transaction ID.

The seed inserts transaction IDs explicitly, so the sequence would otherwise start at an occupied ID. The migration uses setval with the highest seeded transaction ID. The first deposit was verified in PostgreSQL at ID 71.

## Balance and available

Chosen: Balance is completed inflows minus completed outflows. Available balance also subtracts outgoing holds with no matching completed or failed child.

Only COMPLETED entries affect balance. FAILED entries do not move funds. An outgoing HELD entry reduces available until a COMPLETED or FAILED child linked by parent_id matches the same account pair. Alice’s first USD account starts with a balance of 5723.68 and 5423.68 available after a 300.00 hold.

## Monthly stats

Chosen: Completed external cash flows grouped by UTC month and currency. Transfers between the user's own accounts are excluded.

UTC gives both replicas the same month boundary. Completed external inflows and outflows contribute to income and expense respectively. Refunds and chargebacks follow the direction of their completed ledger entry. A transfer between two accounts owned by the same user is excluded. Grouping by currency avoids adding amounts with different units.

## Mutations and concurrency

Chosen: `READ COMMITTED` transactions with account row locks acquired in ID order and an available-funds check after locking. Request keys use a transaction-scoped advisory lock and a unique database constraint.

All mutations lock the participating account rows in ascending ID order. A separate statement reads available funds after the locks are acquired. Under READ COMMITTED, a second withdrawal sees the first committed debit. The two-replica test confirmed that two withdrawals of 10.00 against 12.00 yield one debit and leave 2.00. The advisory lock serializes requests with the same key, and the unique constraint protects the ledger from duplicate keys.

## Nested data in GraphQL

Chosen: `Query.user` loads accounts and the ledger data needed to compute balances. Field resolvers load transaction history and monthly statistics when selected.

Query.user fetches the user and the accounts with the incoming amounts, outgoing amounts, and hold children needed to compute balances. Selecting monthlyStats runs a separate aggregate query. Omitting transactions skips the history resolver. When selected, the current resolver performs one history query per account.

## Database initialization

Chosen: A one-shot Compose migration service runs `prisma migrate deploy` before either app replica starts.

Compose waits for PostgreSQL, runs the migrate service, and starts both replicas only after that service exits successfully. The replicas do not apply migrations during startup. Prisma tracks applied migrations, so a restart can run the migration command safely. For an orchestrated rollout, run one migration job before making the new replicas available.

## Dockerfile

Chosen: A multi-stage build with a separate migration target and a non-root runtime containing the compiled application and production dependencies.

The build stage installs dependencies, generates Prisma Client, and compiles NestJS. The migration target keeps the Prisma CLI. The runtime image copies the compiled output and production dependencies and runs as the node user. In the successful Compose run, both replicas were reported healthy after about 13.4 seconds. The runtime image size was not measured in that run.

## Template conventions

Chosen: Kept the NestJS and Prisma structure, the code-first GraphQL schema, and the migration history. Added a Compose concurrency test and configured Prisma to generate JavaScript import paths.

The project follows the template’s NestJS layout, code-first GraphQL approach, and existing migration history. Schema changes use additional migrations. The Prisma generator now emits JavaScript import specifiers so its compiled ESM client can run from dist. The Docker setup adds a separate migration target, health checks, and two application replicas.
