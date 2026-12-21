import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';
import { exportCassette, saveCassette } from '../src/core/cassette.js';
import { createDemoTraces } from '../src/core/demo-fixtures.js';

const execFileAsync = promisify(execFile);
const CLI_PATH = path.resolve(process.cwd(), 'dist', 'cli.js');

describe('cli', () => {
  it('prints env exports for pwsh and bash', async () => {
    const { stdout: pwshOut } = await execFileAsync(process.execPath, [CLI_PATH, 'env', '--shell', 'pwsh', '--port', '4555']);
    expect(pwshOut).toContain('$env:OPENAI_BASE_URL="http://127.0.0.1:4555/v1"');

    const { stdout: bashOut } = await execFileAsync(process.execPath, [CLI_PATH, 'env', '--shell', 'bash', '--port', '4555']);
    expect(bashOut).toContain('export ANTHROPIC_BASE_URL="http://127.0.0.1:4555"');
  });

  it('runs xray, writes HTML report, and enforces --min-hit-rate exit code', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'oscillo-cli-'));
    const cassetteFile = path.join(dir, 'demo.oscillo.json');
    const htmlFile = path.join(dir, 'report.html');
    await saveCassette(cassetteFile, exportCassette(createDemoTraces()));

    try {
      const { stdout } = await execFileAsync(process.execPath, [CLI_PATH, 'xray', cassetteFile, '--html', htmlFile]);
      expect(stdout).toContain('VOLATILE_TIMESTAMP');
      expect(stdout).toContain('TOOL_ORDER_DRIFT');

      const html = await fs.readFile(htmlFile, 'utf8');
      expect(html).toContain('Oscillo');
      expect(html).toContain('Prompt Cache X-Ray Report');

      await expect(
        execFileAsync(process.execPath, [CLI_PATH, 'xray', cassetteFile, '--min-hit-rate', '0.99']),
      ).rejects.toThrow();
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  it('wraps a child process with auto-injected proxy env vars', async () => {
    const { stdout } = await execFileAsync(process.execPath, [
      CLI_PATH,
      'wrap',
      '--',
      process.execPath,
      '-e',
      'console.log(process.env.OPENAI_BASE_URL + "|" + process.env.ANTHROPIC_BASE_URL)',
    ]);
    expect(stdout.trim()).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/v1\|http:\/\/127\.0\.0\.1:\d+$/);
  });

  it('runs doctor --json and reports environment diagnostics', async () => {
    const { stdout } = await execFileAsync(process.execPath, [CLI_PATH, 'doctor', '--json', '--port', '0']);
    const report = JSON.parse(stdout) as { ok: boolean; node: { ok: boolean; version: string }; nextSteps: string[] };
    expect(report.ok).toBe(true);
    expect(report.node.ok).toBe(true);
    expect(report.nextSteps.length).toBeGreaterThan(0);
  });
});
