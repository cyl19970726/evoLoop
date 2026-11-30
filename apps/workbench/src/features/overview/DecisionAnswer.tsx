// The answer to a 请你确认 request, given under its row of 等你处理的. Loaded when such a row is on the page: the command form and its schemas stay out of
// the 今天 page's own code (and of the first load).
import { ActionForm, option, type MutationContext } from "../../shared/ActionForm";

export interface DecisionAnswerProps { context: MutationContext; requestId: string; version: number; options: readonly string[] }

export default function DecisionAnswer({ context, requestId, version, options }: DecisionAnswerProps) {
  return <ActionForm context={context} embedded requiredPermissions={["task"]} decision title="答复" fields={[
    options.length ? { name: "answer", label: "你的决定", kind: "select" as const, options: options.map(value => option(value, value)) } : { name: "answer", label: "你的决定", kind: "textarea" as const },
    { name: "reason", label: "理由", kind: "textarea" as const }]}
    build={values => ({ type: "decision.request.answer", requestId, expectedVersion: version, answer: values.answer, reason: values.reason })} />;
}
