import { Field, Int, ObjectType } from '@nestjs/graphql';

@ObjectType()
export class WalletAccount {
  id!: number;

  @Field(() => String)
  currency!: string;

  @Field(() => String)
  balance!: string;

  @Field(() => String)
  available!: string;
}

@ObjectType()
export class WalletUser {
  id!: number;

  @Field(() => String)
  name!: string;

  @Field(() => [WalletAccount])
  accounts!: WalletAccount[];
}

@ObjectType()
export class WalletTransaction {
  @Field(() => String)
  amount!: string;

  @Field(() => Date)
  createdAt!: Date;
}

@ObjectType()
export class MonthlyStats {
  @Field(() => String)
  month!: string;

  @Field(() => String)
  currency!: string;

  @Field(() => String)
  income!: string;

  @Field(() => String)
  expense!: string;

  @Field(() => Int)
  count!: number;
}
