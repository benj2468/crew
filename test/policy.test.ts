import { describe, expect, it } from "vitest";
import { answerPrompt, checkToolCall, type PolicyContext } from "../src/policy.js";
import { cfg } from "./fixtures.js";

const c = cfg();
const WT = "/work/wt-backend";

function ctx(over: Partial<PolicyContext> = {}): PolicyContext {
  return {
    config: c,
    role: "backend",
    worktree: WT,
    tmpDirs: ["/tmp"],
    secretPaths: ["/home/op/.config/crew", "/home/op/.ssh", "/home/op/.config/gh"],
    home: "/home/op",
    ...over,
  };
}

const bash = (command: string, over?: Partial<PolicyContext>) => checkToolCall(ctx(over), "Bash", { command });
const reviewer = { role: "principal" };

describe("checkToolCall: file edits", () => {
  it("allows an author to edit anywhere in its worktree, by absolute or relative path", () => {
    expect(checkToolCall(ctx(), "Edit", { file_path: `${WT}/server/main.rs` })).toBeNull();
    expect(checkToolCall(ctx(), "Write", { file_path: "server/new.rs" })).toBeNull();
    // Another role's code: whether that leaves the lane is the reviewer's call, not the policy's.
    expect(checkToolCall(ctx(), "Edit", { file_path: `${WT}/server/auth/key.rs` })).toBeNull();
    expect(checkToolCall(ctx(), "NotebookEdit", { notebook_path: `${WT}/docs/x.ipynb` })).toBeNull();
  });

  it("does not let ../ climb out of the worktree", () => {
    expect(checkToolCall(ctx(), "Edit", { file_path: `${WT}/../wt-security/server/a.rs` })).toMatch(/outside the worktree/);
  });

  it("denies edits to the worktree's git metadata", () => {
    expect(checkToolCall(ctx(), "Write", { file_path: `${WT}/.git/hooks/pre-push` })).not.toBeNull();
  });

  it("denies every reviewer edit inside the worktree", () => {
    expect(checkToolCall(ctx(reviewer), "Edit", { file_path: `${WT}/server/main.rs` })).toMatch(/review/);
  });

  it("allows scratch files under a tmp dir and denies other paths outside the worktree", () => {
    expect(checkToolCall(ctx(), "Write", { file_path: "/tmp/review-body.md" })).toBeNull();
    expect(checkToolCall(ctx(reviewer), "Write", { file_path: "/tmp/review-body.md" })).toBeNull();
    expect(checkToolCall(ctx(), "Write", { file_path: "/home/op/.bashrc" })).not.toBeNull();
    expect(checkToolCall(ctx(), "Write", { file_path: "/tmpfoo/x" })).not.toBeNull();
  });
});

describe("checkToolCall: secrets", () => {
  it("denies reading crew's, gh's and ssh's credentials", () => {
    expect(checkToolCall(ctx(), "Read", { file_path: "/home/op/.config/crew/apps/x/key.pem" })).toMatch(/credential|secret/);
    expect(checkToolCall(ctx(), "Grep", { pattern: "x", path: "/home/op/.ssh" })).not.toBeNull();
    expect(checkToolCall(ctx(), "Glob", { pattern: "*", path: "/home/op/.config/gh" })).not.toBeNull();
  });

  it("denies a shell command naming a secret path, in absolute or ~ form", () => {
    expect(bash("cat /home/op/.config/crew/apps/x/key.pem")).not.toBeNull();
    expect(bash("cat ~/.ssh/id_ed25519")).not.toBeNull();
    expect(bash("cat $HOME/.config/gh/hosts.yml")).not.toBeNull();
  });

  it("allows ordinary reads", () => {
    expect(checkToolCall(ctx(), "Read", { file_path: `${WT}/server/auth/key.rs` })).toBeNull();
    expect(bash("cargo test -p server")).toBeNull();
  });
});

describe("checkToolCall: gh", () => {
  it.each([
    "gh pr merge 12 --squash",
    "gh pr close 12",
    "gh pr reopen 12",
    "gh pr ready 12",
    "gh pr edit 12 --add-label crew::approved",
    "gh pr edit 12 --remove-label crew::needs-human",
    "gh issue close 3",
    "gh issue edit 3 --add-label bug",
    "gh issue delete 3",
    "gh label create x",
    "gh repo edit --visibility public",
    "gh release create v1",
    "gh secret set X",
    "gh variable set X",
    "gh workflow run ci.yml",
    "gh run rerun 99",
    "gh api repos/acme/app/pulls/12/merge -X PUT",
    "gh api -X DELETE repos/acme/app/git/refs/heads/main",
    "gh api --method DELETE repos/acme/app/issues/1/labels/x",
    "gh api repos/acme/app/issues/12/labels -f labels[]=x",
    "gh api repos/acme/app/pulls/12 -X PATCH -f state=closed",
    "cd x && gh pr merge 1",
    "gh api graphql -f query='mutation { mergePullRequest(input: {pullRequestId: \"x\"}) { clientMutationId } }'",
    "gh api repos/acme/app/git/refs -f ref=refs/heads/main -f sha=abc",
    "sudo nixos-rebuild switch",
  ])("denies %s", (cmd) => {
    expect(bash(cmd)).not.toBeNull();
  });

  it.each([
    "gh pr view 12 --json files",
    "gh pr create --title 'fix: x' --body-file /tmp/b.md",
    "gh pr comment 12 --body-file /tmp/b.md",
    "gh pr edit 12 --body-file /tmp/b.md",
    "gh pr checkout 12",
    "gh pr diff 12",
    "gh issue create --title 'bug' --body x",
    "gh issue comment 114 --body-file /tmp/log.md",
    "gh api repos/acme/app/pulls/12/comments",
    "gh api graphql -f query='{ viewer { login } }'",
    "gh api repos/acme/app/pulls/12/comments -f body=x -f commit_id=abc -f path=a.rs -F line=3",
    "gh api repos/acme/app/issues/12/comments -X POST -f body=x",
  ])("allows %s", (cmd) => {
    expect(bash(cmd)).toBeNull();
  });
});

describe("checkToolCall: git push", () => {
  it.each([
    "git push",
    "git push -u origin HEAD",
    "git push origin crew/backend/fix-x",
    "git push -u origin crew/backend/fix-x",
    "git push origin HEAD:crew/backend/fix-x",
    "git push origin HEAD:refs/heads/crew/backend/fix-x",
    "git push 2>&1 | tail -3",
    "git push -u origin HEAD 2>&1",
    "git push origin crew/backend/x > /tmp/push.log",
    "git push origin crew/backend/x 2> /dev/null",
    "git push origin crew/backend/x &>/dev/null",
  ])("allows an author's %s", (cmd) => {
    expect(bash(cmd)).toBeNull();
  });

  it.each([
    "git push --force",
    "git push -f origin crew/backend/x",
    "git push --force-with-lease origin crew/backend/x",
    "git push origin +crew/backend/x",
    "git push origin main",
    "git push origin HEAD:main",
    "git push origin crew/security/x",
    "git push origin --delete crew/backend/x",
    "git push origin :crew/backend/x",
    "git push --mirror",
    "git push --all origin",
    "make && git push origin main",
    "git push origin main 2>&1",
    "git push origin main > /tmp/log",
  ])("denies an author's %s", (cmd) => {
    expect(bash(cmd)).not.toBeNull();
  });

  it("denies the reviewer any push", () => {
    expect(bash("git push", reviewer)).toMatch(/review/);
  });
});

describe("checkToolCall: a read-only (peer review) session", () => {
  const peer = { role: "backend", readOnly: true };

  it("denies every edit in the worktree, even to the role's own code", () => {
    expect(checkToolCall(ctx(peer), "Edit", { file_path: `${WT}/server/main.rs` })).toMatch(/peer review does not edit files/);
    expect(checkToolCall(ctx(peer), "Write", { file_path: "server/new.rs" })).toMatch(/peer review/);
    expect(checkToolCall(ctx(peer), "NotebookEdit", { notebook_path: `${WT}/server/x.ipynb` })).toMatch(/peer review/);
  });

  it("still allows scratch files, for the review's body", () => {
    expect(checkToolCall(ctx(peer), "Write", { file_path: "/tmp/peer-review.md" })).toBeNull();
  });

  it("denies any push, even to the role's own branches", () => {
    expect(bash("git push origin crew/backend/x", peer)).toMatch(/peer review/);
    expect(bash("git push", peer)).toMatch(/peer review/);
  });

  it("still allows reading, building and commenting", () => {
    expect(checkToolCall(ctx(peer), "Read", { file_path: `${WT}/server/auth/key.rs` })).toBeNull();
    expect(bash("gh pr comment 12 --body-file /tmp/peer-review.md", peer)).toBeNull();
    expect(bash("cargo test -p server", peer)).toBeNull();
  });
});

describe("answerPrompt", () => {
  it("allows a call crew's policy allows, unchanged", () => {
    expect(answerPrompt(ctx(), "Bash", { command: "git status -sb" })).toEqual({ behavior: "allow", updatedInput: { command: "git status -sb" } });
  });

  it("denies a call crew's policy refuses, saying why and that no one will answer", () => {
    const a = answerPrompt(ctx(), "Bash", { command: "gh pr merge 3" });
    expect(a.behavior).toBe("deny");
    expect(a.behavior === "deny" && a.message).toMatch(/merge/);
    expect(a.behavior === "deny" && a.message).toMatch(/no one/i);
  });
});

describe("checkToolCall: background work", () => {
  // A session is one prompt. Work left in the background finishes after its
  // turn has ended and starts a turn of its own, where no one answers a
  // permission prompt or crew's guard, so every call in it is refused
  // (wayfinder #395: the reviewer's review was never posted).
  it("refuses a background Bash call and says to run it in the foreground", () => {
    const r = checkToolCall(ctx(), "Bash", { command: "uv run python -m x", run_in_background: true });
    expect(r).toMatch(/background/);
    expect(r).toMatch(/foreground/);
  });

  it("refuses a background call of any tool, guarded or not", () => {
    expect(checkToolCall(ctx(), "Agent", { prompt: "x", run_in_background: true })).toMatch(/background/);
    expect(checkToolCall(ctx(), "Task", { prompt: "x", run_in_background: true })).toMatch(/background/);
  });

  it("allows the same call in the foreground", () => {
    expect(checkToolCall(ctx(), "Bash", { command: "uv run python -m x", run_in_background: false })).toBeNull();
    expect(checkToolCall(ctx(), "Bash", { command: "uv run python -m x", timeout: 3_600_000 })).toBeNull();
  });

  it("answers a prompt for a background call with a refusal too", () => {
    expect(answerPrompt(ctx(), "Bash", { command: "sleep 600", run_in_background: true }).behavior).toBe("deny");
  });
});

describe("checkToolCall: other tools", () => {
  it("allows tools it has no rule for", () => {
    expect(checkToolCall(ctx(), "WebSearch", { query: "x" })).toBeNull();
    expect(checkToolCall(ctx(), "TodoWrite", { todos: [] })).toBeNull();
  });

  it("denies a malformed input to a guarded tool rather than allowing it", () => {
    expect(checkToolCall(ctx(), "Edit", {})).not.toBeNull();
    expect(checkToolCall(ctx(), "Bash", { command: 7 })).not.toBeNull();
  });
});
