import { spawnSync } from 'node:child_process';

export class CommandError extends Error {
  constructor(command, result) {
    const detail = (result.stderr || result.stdout || '').trim();
    super(`${command} failed with exit code ${result.status}${detail ? `: ${detail}` : ''}`);
    this.name = 'CommandError';
    this.command = command;
    this.status = result.status;
    this.stdout = result.stdout || '';
    this.stderr = result.stderr || '';
  }
}

export function quoteArg(value) {
  return `"${String(value).replaceAll('\\', '\\\\').replaceAll('"', '\\"')}"`;
}

export function commandShape(command, args) {
  return [command, ...args.map((arg) => quoteArg(arg))].join(' ');
}

export function runCommand(command, args, options = {}) {
  const display = commandShape(command, args);
  if (!options.quiet) console.log(`$ ${display}`);

  const result = spawnSync(command, args, {
    cwd: options.cwd,
    env: options.env || process.env,
    encoding: 'utf8',
    shell: false,
    maxBuffer: 10 * 1024 * 1024,
  });

  if (result.error) {
    throw new Error(`Unable to execute ${command}: ${result.error.message}`);
  }
  if (result.status !== 0 && !options.allowFailure) {
    throw new CommandError(display, result);
  }
  return result;
}
