import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { it } from 'node:test';
import { CONNECTOR_NAME, CONNECTOR_VERSION } from '../src/version.ts';

it('reports the package name and version in health', () => {
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  assert.equal(CONNECTOR_NAME, pkg.name);
  assert.equal(CONNECTOR_VERSION, pkg.version);
});
