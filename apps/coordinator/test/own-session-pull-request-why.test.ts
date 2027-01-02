// Why a pull request that was asked for is not there, told by what the Turn ran (apps/coordinator/src/own-sessions/pull-request-why.ts), and what
// a page gets of it without reading the words (pull-request-words.ts `pullRequestFailed`). The outputs are those of git 2.50 and gh 2.83.
import assert from "node:assert/strict";
import { test } from "node:test";
import { because, pullRequestFailed, pullRequestProblem } from "../src/own-sessions/pull-request-words.js";
import { mayTell, whyNotDone, whyServiceFailed, type TurnCommand } from "../src/own-sessions/pull-request-why.js";

const ran = (text: string, output: string, exitCode: number | null = 1): TurnCommand => ({ text, output, exitCode });
const why = (lacks: "push" | "open", ...commands: TurnCommand[]) => whyNotDone({ commands, all: true }, lacks);
const loggedOut = "To get started with GitHub CLI, please run:  gh auth login\nAlternatively, populate the GH_TOKEN environment variable with a GitHub API authentication token.\n";
const status = "You are not logged into any GitHub hosts. To log in, run: gh auth login\n";
const pushed = "To https://github.com/acme/app.git\n * [new branch]      work -> work\n";

test("what git and gh write is told in plain words", () => {
  const push = "git push -u origin work", create = "gh pr create --fill";
  for (const [lacks, command, output, code, says] of [
    ["open", create, loggedOut, 4, "会话里没登录 GitHub。"], ["open", create, "", 4, "会话里没登录 GitHub。"], ["open", "gh auth status", status, 1, "会话里没登录 GitHub。"],
    ["open", create, "HTTP 401: Bad credentials (https://api.github.com/graphql)\nTry authenticating with:  gh auth login -h github.com\n", 1, "会话里的 GitHub 登录失效了，要重新登录。"],
    ["open", create, "zsh:1: command not found: gh\n", 127, "会话里没装 GitHub 的命令行 gh。"], ["open", create, "/bin/sh: gh: command not found\n", 127, "会话里没装 GitHub 的命令行 gh。"],
    // It offers to log in, which would help nothing.
    ["open", create, "none of the git remotes configured for this repository point to a known GitHub host. To tell gh about a new GitHub host, please use `gh auth login`\n", 1, "仓库的远端不是 GitHub 上的仓库。"],
    ["open", create, "GraphQL: Could not resolve to a Repository with the name 'acme/app'. (repository)\n", 1, "GitHub 上找不到这个仓库，地址不对，或者登录的账号看不到它。"],
    ["open", create, "pull request create failed: GraphQL: acme-bot does not have the correct permissions to execute `CreatePullRequest` (createPullRequest)\n", 1, "会话里登录的 GitHub 账号没有权限。"],
    ["open", create, "pull request create failed: GraphQL: No commits between main and work (createPullRequest)\n", 1, "这条分支和主线比，没有新的提交，没有可提的。"],
    ["open", create, "error connecting to api.github.com\ncheck your internet connection or https://githubstatus.com\n", 1, "会话里连不上 GitHub。"],
    // It answers 403 to one who asks too often, too: that is over by itself.
    ["open", create, "HTTP 403: API rate limit exceeded for user ID 1. (https://api.github.com/graphql)\n", 1, "GitHub 说问得太勤，等一会儿再试。"], ["open", create, "GraphQL: API rate limit already exceeded for user ID 1.\n", 1, "GitHub 说问得太勤，等一会儿再试。"],
    ["open", create, "gh: You have exceeded a secondary rate limit. Please wait a few minutes before you try again. (HTTP 403)\n", 1, "GitHub 说问得太勤，等一会儿再试。"],
    ["open", create, "pull request create failed: GraphQL: was submitted too quickly (createPullRequest)\n", 1, "GitHub 说问得太勤，等一会儿再试。"],
    ["open", create, "HTTP 403: Resource not accessible by personal access token (https://api.github.com/graphql)\n", 1, "会话里登录的 GitHub 账号没有权限。"],
    ["open", create, "HTTP 403: You have triggered an abuse detection mechanism.\n", 1, "GitHub 说问得太勤，等一会儿再试。"], ["open", create, "pull request create failed: HTTP 429: Too Many Requests\n", 1, "GitHub 说问得太勤，等一会儿再试。"],
    // The help that comes with it says nothing; run by an agent, `gh` writes another one than to somebody at a terminal.
    ["open", "gh pr create --json url", "unknown flag: --json\n\nCreate a pull request on GitHub.\n\nUpon success, the URL of the created pull request will be printed.\n\nUSAGE\n  gh pr create [flags]\n\nLEARN MORE\n  Learn about accessibility experiences using `gh help accessibility`\n", 1, "开 PR 时报错：unknown flag: --json"],
    ["open", "gh pr create -Z", "unknown shorthand flag: 'Z' in -Z\n\nUsage:  gh pr create [flags]\n\nFlags:\n  -w, --web   Open the web browser to create a pull request\n", 1, "开 PR 时报错：unknown shorthand flag: 'Z' in -Z"],
    ["open", "gh pr create --title a x y", "unknown arguments [\"x\" \"y\"]; please quote all values that have spaces\n\nUSAGE\n  gh pr create [flags]\n", 1, "开 PR 时报错：unknown arguments [\"x\" \"y\"]; please quote all values that have spaces"],
    ["open", "gh pr create --title", "flag needs an argument: --title\n\nUsage:  gh pr create [flags]\n\nFlags:\n  -w, --web   Open the web browser to create a pull request\n", 1, "开 PR 时报错：flag needs an argument: --title"],
    ["open", "gh pr create --json url", "unknown flag: --json\n\nUsage:  gh pr create [flags]\n\nFlags:\n  -a, --assignee login\n\nLEARN MORE\n  Learn about accessibility experiences using `gh help accessibility`\n", 1, "开 PR 时报错：unknown flag: --json"],
    ["push", "git push --nope", "error: unknown option `nope'\nusage: git push [<options>] [<repository> [<refspec>...]]\n\n    -v, --[no-]verbose    be more verbose\n", 129, "报错：error: unknown option `nope'"],
    // What is asked of an address may sign it.
    ["push", push, "fatal: unable to access 'https://git.example.test/a.git?X-Amz-Signature=0123abcd&sig=ZZZ/': The requested URL returned error: 500\n", 128, "报错：fatal: unable to access 'https://git.example.test/a.git?…': The requested URL returned error: 500"],
    ["push", push, "error: no answer from git.example.test/a.git?sig=ZZZ, see https://git.example.test/why#token=ZZZ or https://git.example.test/why?\n", 1, "报错：error: no answer from git.example.test/a.git?… see https://git.example.test/why?… or https://git.example.test/why?…"],
    ["open", create, "Warning: 2 uncommitted changes\n\nX No default remote repository has been set.\n", 1, "开 PR 时报错：X No default remote repository has been set."],
    ["push", push, "fatal: could not read Username for 'https://github.com': terminal prompts disabled\n", 128, "会话里没登录 GitHub。"],
    ["push", push, "git@github.com: Permission denied (publickey).\nfatal: Could not read from remote repository.\n\nPlease make sure you have the correct access rights\nand the repository exists.\n", 128, "会话里没登录 GitHub。"],
    ["push", push, "remote: Permission to acme/app.git denied to acme-bot.\nfatal: unable to access 'https://github.com/acme/app.git/': The requested URL returned error: 403\n", 128, "会话里登录的 GitHub 账号没有权限。"],
    ["push", push, "remote: Repository not found.\nfatal: repository 'https://github.com/acme/app.git/' not found\n", 128, "GitHub 上找不到这个仓库，地址不对，或者登录的账号看不到它。"],
    ["push", push, "fatal: '/tmp/nowhere.git' does not appear to be a git repository\nfatal: Could not read from remote repository.\n", 128, "仓库的远端不是 GitHub 上的仓库。"],
    ["push", push, "fatal: unable to access 'https://github.com/acme/app.git/': Could not resolve host: github.com\n", 128, "会话里连不上 GitHub。"],
    ["push", push, "remote: error: GH006: Protected branch update failed for refs/heads/work.\n ! [remote rejected] work -> work (protected branch hook declined)\nerror: failed to push some refs to 'x'\n", 1, "GitHub 不收这次推送，仓库的规矩拦下了。"],
    // Its end was handed on to another command: that one went well.
    ["push", `${push} 2>&1 | tail -3`, "fatal: Authentication failed for 'https://github.com/acme/app.git/'\n", 0, "会话里的 GitHub 登录失效了，要重新登录。"],
    ["push", push, "lint 没过\n\nerror: failed to push some refs to 'x'\nhint: see above\n", 1, "报错：lint 没过"],
  ] as const) assert.deepEqual(why(lacks, ran(command, output, code)), { says, tried: lacks === "push" ? /push/.test(command) : /create/.test(command) }, output);
  // A key in the line that is quoted is no more there than anywhere else.
  assert.doesNotMatch(why("push", ran("git push", `error: bad address https://x:ghp_${"a1B2".repeat(9)}@github.com/acme/app.git\n`)).says!, /ghp_a1B2/);
  assert.equal(why("push", ran("git push", `error: ${"很长".repeat(300)}\n`)).says!.length < 200, true);
});

test("the last that says something counts, and what went through afterwards is no reason", () => {
  const nothing = { says: null, tried: true };
  assert.deepEqual(why("push", ran("git push", "fatal: Authentication failed for 'x'\n", 128), ran("git push", pushed, 0)), nothing);
  assert.deepEqual(why("open", ran("gh pr create", loggedOut, 4), ran("gh auth status", "✓ Logged in to github.com\n", 0), ran("gh pr create", "https://github.com/acme/app/pull/7\n", 0)), nothing);
  // A push that failed is not made good by a question that was answered.
  assert.equal(why("push", ran("git push", "fatal: Authentication failed for 'x'\n", 128), ran("gh pr list", "[]\n", 0)).says, "会话里的 GitHub 登录失效了，要重新登录。");
  // Why it got no further, before a line nobody here knows.
  assert.equal(why("open", ran("gh pr create", "something odd\n"), ran("gh auth status", status)).says, "会话里没登录 GitHub。");
  // The commits got there: whatever was wrong with a push before that has nothing to do with the pull request.
  assert.deepEqual(why("open", ran("git push", "fatal: Authentication failed for 'x'\n", 128)), { says: null, tried: false });
  // Answers, and none of them an error of the work: no pull request yet, a page of the API that is not there, and words of a pull request.
  assert.deepEqual(why("open", ran("gh pr view", 'no pull requests found for branch "work"\n'), ran("gh api repos/acme/app/branches/main/protection", "gh: Not Found (HTTP 404)\n"),
    ran("gh pr view 6", `${"上一个。".repeat(300)}run gh auth login first\n`, 0)), { says: null, tried: false });
  assert.equal(whyNotDone({ commands: [], all: false }, "push").tried, null, "nobody can say that it was not tried");
});

test("which commands were to push or to open one, by what they run and not by the words they hold", () => {
  const did = (text: string, lacks: "push" | "open") => why(lacks, ran(text, "", 0)).tried;
  for (const text of ["git push", "bash -lc 'git add -A && git commit -m x && git push -u origin work'", "/bin/zsh -lc \"cd app && git push\"", 'git -C "/a b/c" push', "git -c a='b c' push", "git -c http.version=HTTP/1.1 push",
    "git \\\n  push origin work", "GIT_TERMINAL_PROMPT=0 timeout 60 git push", "if ! git push; then echo no; fi", "for i in 1 2; do git push && break; done",
    'out="$(git push 2>&1)"; echo "$out"', "# let's push it\ngit push -u origin 'work'", "git commit -F - <<'EOF'\ndon't round\nEOF\ngit push && gh pr create --title 'x'", "git commit -F - <<'EOF'\n5\" screen\nEOF\ngit push",
    `/bin/zsh -lc 'git commit -m '"'"'x'"'"' && git push'`, "bash -lc \"bash -c 'git push'\"", "git -C $(git rev-parse --show-toplevel) push", "env -u X git push", "{ git push; }", "(cd app && git push)"]) { assert.equal(mayTell(text), true, text); assert.equal(did(text, "push"), true, text); }
  for (const text of ["git stash push", "git commit -m 'then git push'", "git push --dry-run", "rg 'git push' docs", "echo git push", "ls # then git push", "cat > a.md <<'EOF'\ngit push\nEOF", "echo `git push`"]) assert.notEqual(did(text, "push"), true, text);
  for (const text of ["npm test", "gh pr view", "git pull && git status"]) assert.equal(did(text, "push"), false, text);
  // Named, and not seen to be run: nobody says that it was not.
  assert.equal(did("echo `git push`", "push"), null);
  for (const text of ["gh pr create --fill", "GH_PROMPT_DISABLED=1 /opt/homebrew/bin/gh pr create", "gh -R acme/app pr create", "url=$(gh pr create --fill)", 'url="$(gh pr create --fill)"; echo "$url"', 'gh pr create --title x --body "$(cat <<\'EOF\'\nit\'s "done"\nEOF\n)"', "gh api graphql -f query='mutation { createPullRequest(input: {}) { clientMutationId } }'", "gh api repos/acme/app/pulls -f title=x -f head=work", "gh api -X POST 'repos/acme/app/pulls' --input body.json"]) {
    assert.equal(mayTell(text), true, text); assert.equal(did(text, "open"), true, text); }
  for (const text of ["gh pr create --help", "gh api 'repos/acme/app/pulls?head=acme:work'", "gh pr view", "rg 'gh pr create|gh auth' docs"]) assert.notEqual(did(text, "open"), true, text);
});

test("only the lines of git and gh themselves say why, and each only of its own", () => {
  const refused = "error: failed to push some refs to 'x'\n";
  // What a hook or a test wrote beside them.
  assert.equal(why("push", ran("git push", `psql: Connection refused\n1 test failed\n${refused}`)).says, "报错：1 test failed");
  assert.equal(why("push", ran("npm test && git push", "✖ answers HTTP 403 to a stranger\n1 failed\n")).says, "报错：1 failed");
  assert.equal(why("push", ran("git push", `expected HTTP 401 Bad credentials\n${refused}`)).says, "报错：expected HTTP 401 Bad credentials");
  assert.deepEqual(why("open", ran("rg 'gh pr create|gh auth' docs", "docs/a.md: run gh auth login\n", 0)), { says: null, tried: null });
  // A backtick that is only a character of a message hides nothing; nor does a reason of before outlive another try.
  for (const text of ['git commit -m "fix: \\`foo\\` 的取整" && git push 2>&1 | tail -3', "git commit -m 'fix: `foo`' && git push 2>&1 | tail -3"])
    assert.deepEqual(why("push", ran(text, "fatal: could not read Username for 'https://github.com': terminal prompts disabled\n", 0)), { says: "会话里没登录 GitHub。", tried: true });
  assert.deepEqual(why("open", ran('gh pr create --body "改 \\`x\\`"', "GraphQL: Something odd (createPullRequest)\n")), { says: "开 PR 时报错：GraphQL: Something odd (createPullRequest)", tried: true });
  // The line is not read as the shell does, and what git wrote is told all the same.
  assert.deepEqual(why("push", ran("echo `git push`", "fatal: could not read Username for 'https://github.com': terminal prompts disabled\n")), { says: "会话里没登录 GitHub。", tried: null });
  // Another program is missing, or failed.
  assert.equal(why("open", ran("timeout 60 gh pr create --fill", "zsh:1: command not found: timeout\n", 127)).says, "开 PR 时报错：zsh:1: command not found: timeout");
  // Both in one command, whichever failed for what.
  assert.equal(why("push", ran("git push; gh pr create", "fatal: could not read Username for 'https://github.com': terminal prompts disabled\nzsh:1: command not found: gh\n", 127)).says, "会话里没登录 GitHub。");
  assert.equal(why("push", ran("git push; gh pr create", "error: src refspec work does not match any\nerror: failed to push some refs to 'x'\nnone of the git remotes configured for this repository point to a known GitHub host.\n")).says, "报错：error: src refspec work does not match any");
  assert.equal(why("open", ran("git push || git push; gh pr create", `fatal: unable to access 'x': Could not resolve host: github.com\n${pushed}GraphQL: Something odd (createPullRequest)\n`)).says, "开 PR 时报错：GraphQL: Something odd (createPullRequest)");
  // What was asked, tried without doing it, or not let run afterwards takes nothing back.
  const may = ran("gh pr create", "pull request create failed: GraphQL: Resource not accessible by personal access token (createPullRequest)\n");
  assert.equal(why("open", may, ran("gh api 'repos/acme/app/pulls?head=acme:work'", "[]\n", 0)).says, "会话里登录的 GitHub 账号没有权限。");
  const denied = ran("git push", "fatal: unable to access 'https://github.com/acme/app.git/': The requested URL returned error: 403\n", 128);
  assert.equal(why("push", denied, ran("git push --dry-run", "", 0), ran("git push", "", null)).says, "会话里登录的 GitHub 账号没有权限。");
  // GitHub refuses for more than the rules of a repository, and what matters is not always said last.
  assert.match(why("push", ran("git push", "remote: error: GH007: Your push would publish a private email address.\n ! [remote rejected] work -> work (push declined due to email privacy restrictions)\n" + refused)).says!, /^报错：remote: error: GH007: /);
  assert.equal(why("push", ran("git push", "remote: error: GH001: Large files detected.\nremote: error: File a.bin is 120.00 MB; this exceeds GitHub's file size limit of 100.00 MB\n ! [remote rejected] work -> work (pre-receive hook declined)\n" + refused)).says, "报错：remote: error: GH001: Large files detected.");
  assert.equal(why("push", ran("git push", "ERROR: Permission to acme/app.git denied to bot.\nfatal: Could not read from remote repository.\n", 128)).says, "会话里登录的 GitHub 账号没有权限。");
  assert.equal(why("open", ran("gh auth status", "github.com\n  X Failed to log in to github.com account acme (keyring)\n  - Active account: true\n  - The token in keyring is invalid.\n")).says, "会话里的 GitHub 登录失效了，要重新登录。");
  assert.equal(why("open", ran("gh pr create", 'pull request create failed: Post "https://api.github.com/graphql": dial tcp: lookup api.github.com: no such host\n')).says, "会话里连不上 GitHub。");
  assert.match(why("open", ran("gh pr create", "none of the git remotes configured for this repository correspond to the GH_HOST environment variable. Try adding a matching remote or unsetting the variable\n")).says!, /^开 PR 时报错：/);
  assert.equal(why("push", ran("git push", "Host key verification failed.\nfatal: Could not read from remote repository.\n", 128)).says, "报错：Host key verification failed.");
  assert.equal(why("push", ran("git push", "\u001b[31mfatal: Authentication failed for 'x'\u001b[0m\n", 128)).says, "会话里的 GitHub 登录失效了，要重新登录。");
});

test("a very long command or output is read quickly, and a credential the cut goes through is not shown", () => {
  const began = Date.now();
  for (const word of ["git -", "gh api ", "git -c ", "'", '"', "sh -c '", "timeout -", "a=1 ", "$(", "$(x)", "env -u ", "git push;"]) for (const times of [60_000, Math.floor(19_000 / word.length)]) why("push", ran(word.repeat(times), "x", 1));
  for (const line of ["remote: ", "fatal: unable to access '", "GraphQL: ", "gh: ", " ", "\u001b["]) why("push", ran("git push; gh pr create", line.repeat(120_000), 1));
  assert.equal(Date.now() - began < 2_000, true, `${Date.now() - began} ms`);
  assert.doesNotMatch(why("push", ran("git push", `error: ghp_${"a1B2".repeat(9)}${" ".repeat(19_980)}`)).says ?? "", /a1B2/);
});

test("the reason is put where the state alone stood, and kept until something else is tried", () => {
  const none = "这条分支还没有开着的 PR。", branch = "推送没成功，GitHub 上还没有这条分支。", login = "会话里没登录 GitHub。";
  const open = (turn: Parameters<typeof because>[1], before?: string | null) => because({ missing: none, lacks: "open" }, turn, before);
  const push = (turn: Parameters<typeof because>[1], before?: string | null) => because({ missing: before === undefined ? branch : branch.slice(6), lacks: "push" }, turn, before);
  assert.equal(because({ missing: "还有没提交的改动。", lacks: null }, null), "还有没提交的改动。");
  assert.equal(open({ says: login, tried: true }), login); assert.equal(push({ says: login, tried: true }), `推送没成功，${login}`);
  assert.equal(open({ says: null, tried: false }), "没看到它去开 PR。"); assert.equal(push({ says: null, tried: false }), "没看到它去推，GitHub 上还没有这条分支。");
  for (const turn of [null, { says: null, tried: null }, { says: null, tried: true }]) {
    assert.equal(open(turn), "这条分支还没有开着的 PR，没查出原因。"); assert.equal(push(turn), "推送没成功，没查出原因，GitHub 上还没有这条分支。");
  }
  // Looked at again after a Turn that did something else, after one that tried again, and after the push went through by hand.
  const idle = { says: null, tried: false }, again = { says: null, tried: true };
  for (const why of [login, "开 PR 时报错：X odd", "没看到它去开 PR。"]) { assert.equal(open(idle, `没建成 PR：${why}`), why); assert.equal(open(null, `没建成 PR：${why}`), why); }
  for (const why of [`推送没成功，${login}`, "推送没成功，报错：lint 没过", "没看到它去推，GitHub 上还没有这条分支。"]) assert.equal(push(idle, `没建成 PR：${why}`), why);
  assert.equal(push(idle, "没建成 PR：推送没成功，没查出原因，GitHub 上还没有这条分支。"), "推送没成功，没查出原因，GitHub 上还没有这条分支。");
  assert.equal(push(idle, `PR 没更新成：推送没成功，${login}`), `推送没成功，${login}`);
  assert.equal(open(again, `没建成 PR：${login}`), "这条分支还没有开着的 PR，没查出原因。"); assert.equal(push(again, `没建成 PR：推送没成功，${login}`), "GitHub 上还没有这条分支。");
  assert.equal(open(idle, `没建成 PR：推送没成功，${login}`), "这条分支还没有开着的 PR，没查出原因。");
  // What GitHub did not answer then says nothing of the push.
  assert.equal(push(idle, "还不知道 PR 建没建：连不上 GitHub。会再查。"), "GitHub 上还没有这条分支。");
  assert.equal(because({ missing: "远端 origin 是这台电脑上的文件夹，不是 GitHub。", lacks: "open" }, idle), "远端 origin 是这台电脑上的文件夹，不是 GitHub。");
});

test("a page is told what failed and why without reading the words", () => {
  const of = (problem: string | null) => { const found = pullRequestFailed(problem); return found && [found.what, found.known, found.reason, found.says]; };
  const said = (missing: string, open = false) => of(pullRequestProblem({ pushed: null, missing, known: true }, open));
  assert.deepEqual(said("会话里没登录 GitHub。"), ["open", true, "not_logged_in", "会话里没登录 GitHub。"]);
  assert.deepEqual(said("推送没成功，会话里没登录 GitHub。", true), ["update", true, "not_logged_in", "会话里没登录 GitHub。"]);
  assert.deepEqual(said("推送没成功，没查出原因，GitHub 上还没有这条分支。"), ["open", true, "unknown", "没查出原因，GitHub 上还没有这条分支。"]);
  // What it quotes may read like any of the others.
  assert.deepEqual(said("开 PR 时报错：X 会话里没登录 GitHub"), ["open", true, "other", "开 PR 时报错：X 会话里没登录 GitHub"]);
  for (const [missing, reason] of [["会话里的 GitHub 登录失效了，要重新登录。", "not_logged_in"], ["会话里没装 GitHub 的命令行 gh。", "no_gh"], ["仓库的远端不是 GitHub 上的仓库。", "wrong_repository"], ["这个仓库没有叫 origin 的远端。", "wrong_repository"],
    ["远端 origin 是这台电脑上的文件夹，不是 GitHub。", "wrong_repository"], ["GitHub 上找不到这个仓库，地址不对，或者登录的账号看不到它。", "wrong_repository"], ["会话里登录的 GitHub 账号没有权限。", "not_allowed"],
    ["推送没成功，GitHub 不收这次推送，仓库的规矩拦下了。", "not_allowed"], ["会话里连不上 GitHub。", "offline"], ["GitHub 说问得太勤，等一会儿再试。", "too_often"], ["这条分支和主线比，没有新的提交，没有可提的。", "nothing_new"], ["工作目录不在分支 work 上。", "other_branch"],
    ["还有没提交的改动。", "uncommitted"], ["推送没成功，GitHub 上有本地没有的改动。再试一次，它会先合进来。", "others_pushed"], ["GitHub 上还是旧的一版。", "not_pushed"], ["没看到它去开 PR。", "not_tried"], ["没看到它去推，GitHub 上还是旧的一版。", "not_tried"],
    // As they were written before anybody looked for a reason.
    ["这条分支还没有开着的 PR。", "unknown"], ["推送没成功，GitHub 上还没有这条分支。", "unknown"]] as const) assert.equal(said(missing)![2], reason, missing);
  assert.deepEqual(of("还不知道 PR 建没建：连不上 GitHub。会再查。"), ["open", false, "offline", "连不上 GitHub。"]);
  assert.deepEqual(of("还不知道 PR 更新没有：查不到 PR，服务那台电脑没登录 GitHub，或者现在连不上。会再查。"), ["update", false, "unknown", "服务那台电脑没登录 GitHub，或者现在连不上。"]);
  assert.deepEqual(of("推上去了，但查不到 PR，服务那台电脑没登录 GitHub。"), ["update", false, "not_logged_in", "服务那台电脑没登录 GitHub。"]);
  assert.deepEqual(of("推上去了，但 PR 可能已经关了或者合了。"), ["update", true, "closed", "PR 可能已经关了或者合了。"]);
  // None of these is one that was not made, or not brought up to date.
  for (const problem of [null, "别的问题。", "PR 开好了，还有 1 个文件没提交：done.log。", "推上去了，但后来又改了 2 个文件，还没推。"]) assert.equal(of(problem), null);
});

test("the service's own `gh` and git are told apart the same way", () => {
  assert.deepEqual(whyServiceFailed("error connecting to api.github.com", "gh"), { reason: "offline", says: "服务那台电脑连不上 GitHub。" });
  assert.deepEqual(whyServiceFailed(status, "gh"), { reason: "not_logged_in", says: "服务那台电脑没登录 GitHub。" });
  assert.equal(whyServiceFailed("signal: killed", "git"), null);
});
