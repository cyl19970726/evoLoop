const short = sha => (sha ?? "").slice(0, 8);

/**
 * Lineage of the PR head, newest first: [{ sha, safe, why }]. An entry is `safe` when that commit is only the
 * result of bringing main into the commit below it: exactly two parents, the second one already on main, and
 * its tree equals the clean merge of both parents. A missing proof stops the walk at that commit.
 */
export async function buildLineage(adapter, headSha, { maxDepth = Infinity, baseSha, stopAt } = {}) {
  const lineage = [];
  const visited = new Set();
  let current = headSha;
  for (let depth = 0; depth < maxDepth && current; depth += 1) {
    if (visited.has(current)) break;
    visited.add(current);
    if (current === stopAt) {
      lineage.push({sha: current, safe: false, why: ""});
      break;
    }
    let firstParent, safe = false, why = "";
    let divergent = false, unread = false;
    let evidence = `无法读取提交 ${current}`;
    try {
      const commit = await adapter.commit(current);
      if (commit.sha !== current || !Array.isArray(commit.parents)) throw Error("incomplete commit");
      const verifiedCommit = [commit.tree, ...commit.parents].every(value =>
        typeof value === "string" && /^[a-f0-9]{40}$/i.test(value));
      if (baseSha && !verifiedCommit) throw Error("incomplete commit");
      firstParent = commit.parents[0];
      const second = commit.parents[1];
      evidence = `无法核对父提交 ${second} 与主干的关系`;
      if (commit.parents.length !== 2) {
        divergent = verifiedCommit;
        why = `${short(current)} 不是合并提交(${commit.parents.length} 个父提交),不能作为纯主干更新`;
      } else if (!await adapter.onMain(second, baseSha)) {
        divergent = verifiedCommit;
        why = `${short(current)} 的第二个父提交 ${short(second)} 不在 ${baseSha ?? "main"} 上`;
      } else {
        evidence = `无法重算提交 ${current} 的干净合并树`;
        const cleanTree = await adapter.cleanMergeTree(firstParent, second);
        safe = Boolean(commit.tree && cleanTree === commit.tree);
        divergent = verifiedCommit && !safe && /^[a-f0-9]{40}$/i.test(cleanTree ?? "");
        if (!safe && baseSha) why = divergent ? `提交 ${current} 的树 ${commit.tree} 与干净合并树 ${cleanTree} 不符` : evidence;
        else if (!safe) why = `${short(current)} 无法证明内容只是把 main 合进来（合并树不符或无法重算）`;
      }
    } catch {
      why = evidence;
      unread = true;
    }
    lineage.push({ sha: current, safe, why, ...(divergent && {divergent}), ...(unread && {unread}) });
    if (!safe) break;
    current = firstParent;
  }
  return lineage;
}
