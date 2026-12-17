'use strict';

const {readdirSync, readFileSync, readlinkSync, statSync} = require('node:fs');
const {join, resolve} = require('node:path');

// Recover only an older transport from this installation. A PID on its own
// cannot prove that a process owns the session lock.
function transportOwner(lock, root) {
  try {
    const wanted=statSync(lock);
    for(const entry of readdirSync('/proc')) {
      if(!/^\d+$/.test(entry)) continue;
      const proc='/proc/'+entry;
      try {
        if(readlinkSync(proc+'/cwd')!==root) continue;
        const [bin,script]=readFileSync(proc+'/cmdline','utf8').split('\0');
        if(!/(?:^|\/)node$/.test(bin) || !script ||
            resolve(root,script)!==join(root,'transport/main.cjs')) continue;
        for(const fd of readdirSync(proc+'/fdinfo')) {
          const info=readFileSync(proc+'/fdinfo/'+fd,'utf8');
          if(!new RegExp('^lock:\\s+\\d+: FLOCK\\s+ADVISORY\\s+WRITE\\s+'+entry+'\\s','m').test(info)) continue;
          const held=statSync(proc+'/fd/'+fd);
          if(held.dev===wanted.dev && held.ino===wanted.ino) return Number(entry);
        }
      } catch { /* The process may belong to another app or have just exited. */ }
    }
  } catch { /* Some Android builds restrict process information. */ }
  return null;
}

module.exports={transportOwner};
