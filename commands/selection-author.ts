import type { Context } from "@earendil-works/pi-roam/v1";
import { inputAuthor } from "@earendil-works/pi-roam/v1/harness";
import { InboxDoc, LiveDoc, type ToolExecutionApi } from "@earendil-works/pi-roam/v1/worker";

// Search, queue edits, and a nested Code Mode start can all belong to the same human request.
// A previous person in the transcript is not evidence about the current run.
export async function selectionAuthor(api: ToolExecutionApi, ctx: Context) {
	if (api.wake || ctx.abortSignal?.aborted) return;
	return api.commit(async (tx) => {
		const id = api.conversationId;
		const { run, tools, nestedTools } = await tx.doc(LiveDoc, id);
		if (!run || run.inputs.length !== 1 || run.first === undefined || (await tx.doc(InboxDoc, id)).items.length)
			return;
		const nested =
			api.caller === "tools"
				? nestedTools?.find(
						(call) => call.taskId === api.taskId && call.callId === api.callId && call.status === "running",
					)
				: undefined;
		if (api.caller === "tools" && !nested) return;
		const root = tools?.find(
			(call) =>
				call.taskId === (nested?.parentTaskId ?? api.taskId) &&
				call.callId === (nested?.parentCallId ?? api.callId),
		);
		if (!root || root.unoffered || root.status !== "running") return;
		const task = await tx.task(api.taskId);
		if (
			!task ||
			task.state.status !== "running" ||
			task.owner !== (nested?.parentTaskId ?? run.taskId) ||
			task.abortRequested ||
			task.restarts
		)
			return;
		if (nested) {
			const parent = await tx.task(nested.parentTaskId);
			if (!parent || parent.owner !== run.taskId || parent.abortRequested || parent.restarts) return;
		}
		const generation = await tx.task(run.taskId);
		if (!generation || generation.abortRequested || generation.restarts) return;
		const input = await tx.submission(run.inputs[0]);
		if (
			input?.type !== "input" ||
			input.status !== "placed" ||
			input.conversationId !== id ||
			input.entry !== run.first
		)
			return;
		const entry = await tx.entry(input.entry);
		const message = entry?.model?.[0];
		if (message?.role !== "user") return;
		// A stalled run must not grant an unattended cold start hours later.
		const age = Date.now() - message.timestamp;
		if (!(age >= 0 && age < 300_000)) return;
		const author = inputAuthor(entry);
		return author?.kind === "person" ? author.person : undefined;
	}, ctx);
}
