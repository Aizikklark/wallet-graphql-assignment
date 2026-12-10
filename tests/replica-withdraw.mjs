import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { promisify } from 'node:util';

const exec = promisify(execFile);
const url = 'http://127.0.0.1:3000/graphql';

const requestInContainer = `
  const response = await fetch('http://127.0.0.1:3000/graphql', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ query: process.argv[1] }),
    signal: AbortSignal.timeout(10000),
  });
  console.log(await response.text());
`;

async function requestReplica(index, query) {
  const { stdout } = await exec('docker', [
    'compose', 'exec', '-T', '--index', String(index), 'app',
    'node', '--input-type=module', '-e', requestInContainer, query,
  ]);

  return JSON.parse(stdout);
}

async function getGbpAccount() {
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      query: '{ user(name: "Alice") { accounts { currency balance available } } }',
    }),
    signal: AbortSignal.timeout(10000),
  });

  assert.ok(response.ok, `GraphQL returned HTTP ${response.status}`);
  const result = await response.json();
  assert.equal(result.errors, undefined, JSON.stringify(result.errors));

  const account = result.data.user.accounts.find(
    ({ currency }) => currency === 'GBP',
  );
  assert.ok(account, 'Alice GBP account was not found');
  return account;
}

function toCents(amount) {
  return BigInt(amount.replace('.', ''));
}

function formatCents(cents) {
  const whole = cents / 100n;
  const fraction = String(cents % 100n).padStart(2, '0');
  return `${whole}.${fraction}`;
}

const before = await getGbpAccount();
const availableBefore = toCents(before.available);

assert.ok(availableBefore >= 0n, 'Test account has a negative available balance');

const depositCents = 1000n;
const expectedAvailableCents = 200n;
const withdrawalCents = availableBefore + depositCents - expectedAvailableCents;
const withdrawalAmount = formatCents(withdrawalCents);
const runId = randomUUID();

const deposit = await requestReplica(1, `
  mutation {
    deposit(accountId: 104, amount: "${formatCents(depositCents)}", requestKey: "${runId}-deposit") {
      amount
    }
  }
`);

assert.equal(deposit.errors, undefined, JSON.stringify(deposit.errors));
assert.equal(deposit.data.deposit.amount, formatCents(depositCents));

const results = await Promise.all(
  [1, 2].map((index) =>
    requestReplica(index, `
      mutation {
        withdraw(accountId: 104, amount: "${withdrawalAmount}", requestKey: "${runId}-withdraw-${index}") {
          amount
        }
      }
    `),
  ),
);

assert.equal(
  results.filter((result) => result.data?.withdraw?.amount === withdrawalAmount).length,
  1,
  JSON.stringify(results),
);

assert.equal(
  results.filter((result) =>
    result.errors?.some(({ message }) => message === 'Insufficient available funds.'),
  ).length,
  1,
  JSON.stringify(results),
);

const after = await getGbpAccount();
assert.equal(
  toCents(after.balance),
  toCents(before.balance) + depositCents - withdrawalCents,
);
assert.equal(toCents(after.available), expectedAvailableCents);

console.log(
  `PASS: one withdrawal of ${withdrawalAmount} succeeded, ` +
    `one was rejected, GBP available is ${after.available}.`,
);