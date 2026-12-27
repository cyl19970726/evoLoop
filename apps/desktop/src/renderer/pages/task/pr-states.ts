/** A pull request's state, said and coloured alike wherever it is said. In a file of its own: the Session's page reads it and takes nothing else of the Task's. */
export const states = { open: ["开着", "text-running"], merged: ["已合并", "text-(--role-green)"], closed: ["已关闭", "text-text-secondary"], unread: ["没读到", "text-text-secondary"] } as const;
