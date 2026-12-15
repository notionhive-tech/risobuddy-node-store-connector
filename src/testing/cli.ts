#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { runContractSuite, type CheckResult } from './suite.ts';

// risobuddy-contract-test: checks that a store answers the RisoBuddy store contract.
//
//   RISOBUDDY_SECRET=... npx risobuddy-contract-test --url https://shop.example/wp-json
//
// Exits with 1 when a check fails.

const usage = `Usage: risobuddy-contract-test --url <address> [--create-orders] [--phone <+E.164>]

  --url            Where the contract routes start, without /risobuddy/v1
                   (WooCommerce: https://shop.example/wp-json)
  --create-orders  Also place test orders, to check ordering and idempotency.
                   Only against a test store: real orders are created.
  --phone          Phone number of the test orders (default +8801700000000)

The secret is read from the RISOBUDDY_SECRET environment variable.`;

async function main(): Promise<number> {
  let values;
  try {
    ({ values } = parseArgs({
      options: {
        url: { type: 'string' },
        'create-orders': { type: 'boolean', default: false },
        phone: { type: 'string' },
        help: { type: 'boolean', short: 'h', default: false },
      },
    }));
  } catch (error) {
    console.error(`${(error as Error).message}\n\n${usage}`);
    return 2;
  }
  const secret = process.env.RISOBUDDY_SECRET;
  if (values.help || !values.url || !secret) {
    console.error(
      values.help ? usage : `${!secret ? 'RISOBUDDY_SECRET is not set.\n\n' : ''}${usage}`,
    );
    return values.help ? 0 : 2;
  }

  console.log(`Checking ${values.url} against the RisoBuddy store contract 1.x\n`);
  const result = await runContractSuite({
    baseUrl: values.url,
    secret,
    createOrders: values['create-orders'],
    phone: values.phone,
    onResult: print,
  });
  const count = (status: CheckResult['status']) =>
    result.results.filter((r) => r.status === status).length;
  console.log(
    `\n${count('passed')} passed, ${count('failed')} failed, ${count('skipped')} skipped`,
  );
  return result.passed ? 0 : 1;
}

function print(result: CheckResult): void {
  const mark = { passed: '✓', failed: '✗', skipped: '-' }[result.status];
  const suffix = result.status === 'skipped' ? ` (skipped: ${result.notes[0]})` : '';
  console.log(`${mark} ${result.name}${suffix}`);
  if (result.status === 'failed') for (const note of result.notes) console.log(`    ${note}`);
}

process.exitCode = await main();
