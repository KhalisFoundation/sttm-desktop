// Runs the installer build, and runs it again when macOS could not eject the disk image it had
// just made ("hdiutil: couldn't eject ... Resource busy"). That is a fault of the build machine
// (something else on it is still reading the image), not of the code: it failed three Intel Mac
// builds out of nine. Any other failure is not retried.

const RETRIES = 2;
const WAIT_MS = 20000;

const isEjectFault = (err) => {
  const text = `${(err && err.message) || ''}\n${(err && err.stdout) || ''}\n${(err && err.stderr) || ''}`;
  return /hdiutil/i.test(text) && /resource busy|couldn't eject|detach/i.test(text);
};

// Disk images a failed attempt left mounted would make the next attempt fail the same way.
const ejectLeftovers = async (exec) => {
  try {
    const { stdout } = await exec('hdiutil info');
    const mounts = stdout
      .split('\n')
      .map((line) => (line.match(/(\/Volumes\/SikhiToTheMax.*)$/) || [])[1])
      .filter(Boolean);
    await Promise.all(
      mounts.map((mount) => exec(`hdiutil detach -force "${mount.trim()}"`).catch(() => {})),
    );
  } catch (_) {
    /* best effort */
  }
};

// exec: (command) => Promise<{ stdout, stderr }>. Resolves with the output of the attempt that
// worked; rejects with the last error.
const buildWithRetry = async (
  command,
  // eslint-disable-next-line no-console
  { exec, retries = RETRIES, waitMs = WAIT_MS, log = console.log } = {},
) => {
  for (let attempt = 0; ; attempt += 1) {
    try {
      // eslint-disable-next-line no-await-in-loop
      return await exec(command);
    } catch (err) {
      if (attempt >= retries || !isEjectFault(err)) throw err;
      log(
        `Build attempt ${attempt + 1} failed because macOS could not eject the disk image; trying again (${retries - attempt} left)`,
      );
      // eslint-disable-next-line no-await-in-loop
      await ejectLeftovers(exec);
      // eslint-disable-next-line no-await-in-loop
      await new Promise((resolve) => {
        setTimeout(resolve, waitMs);
      });
    }
  }
};

module.exports = { buildWithRetry, isEjectFault };
