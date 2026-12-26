import { useEffect, useState } from 'react';
import { databaseQueryFingerprint, databaseTargetFingerprint } from '@orkeva/shared';

/** Do not keep a hash from the previous render while async Web Crypto resolves
 * a changed draft. Failure to calculate a hash never authorizes a table action. */
function useFingerprint(input: string | undefined, calculate: () => Promise<string>) {
  const [verified, setVerified] = useState<{ input: string; hash: string }>();
  useEffect(() => {
    if (input === undefined) return;
    let current = true;
    void calculate().then(hash => { if (current) setVerified({ input, hash }); }, () => {
      if (current) setVerified(undefined);
    });
    return () => { current = false; };
    // The input includes each argument to calculate.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [input]);
  return input !== undefined && verified?.input === input ? verified.hash : undefined;
}

export function useDatabaseFingerprints(path: string, sql: string, repoPath: string, worktreePath?: string, forkRootId?: string, enabled = true) {
  const target = useFingerprint(enabled ? JSON.stringify([path.trim(), repoPath, worktreePath, forkRootId]) : undefined,
    () => databaseTargetFingerprint(path, repoPath, worktreePath, forkRootId));
  const query = useFingerprint(enabled ? sql.trim() : undefined, () => databaseQueryFingerprint(sql));
  return { target, query };
}
