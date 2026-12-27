// `evoloop numbers …`: how often something happened before a change and after it (docs/architecture/contracts.md, 改前改后的数). One GET, printed as it came.
export const numbersHelp = [
  "numbers platform-rejections --code CODE | deliveries-sent-back | work-stalled | bad-use | group-first-reply | pull-requests --project UUID --installed ISO --checked ISO (read only: how often, out of how many, before --installed and since --checked, over stretches of one length; for the owner, the Leader and whoever the instance names)",
];
export const numbersValueOptions = ["installed", "checked"];
export const numbersPath = (projectId: string, measure: string, given: { installed: string; checked: string; code?: string | undefined }): string =>
  `/api/projects/${projectId}/numbers/${encodeURIComponent(measure)}?${new URLSearchParams({ installed: given.installed, checked: given.checked, ...(given.code === undefined ? {} : { code: given.code }) })}`;
