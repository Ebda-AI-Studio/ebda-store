/**
 * Prints each test file's name as a worker picks it up. The default reporter prints a file only when it ENDS, so a run that
 * stalls until the step limit never names the file it was on: read the names started here that have no result line.
 */
export const fileStartReporter = {
  onTestModuleQueued(testModule) {
    process.stdout.write(`[file start] ${testModule.relativeModuleId}\n`);
  },
};

/** A `reporters` list replaces vitest's own defaults, including the one it adds on GitHub Actions: name both. */
export function reportersWithFileStart(env = process.env) {
  return [
    'default',
    ...(env.GITHUB_ACTIONS === 'true' ? ['github-actions'] : []),
    fileStartReporter,
  ];
}
