import { randomUUID } from "node:crypto";
import type { createAiChatCommands } from "./aiChatCommands.ts";
import type { historyService } from "../../history/runtime.ts";
import type storage from "../../../storage.ts";

type Job = {
	id: string;
	scope: string;
	chatId: string;
	image: boolean;
	status: "queued" | "running" | "completed" | "failed" | "cancelled" | "interrupted";
	prompt: string;
	truncate?: string;
	text: string;
	phase?: "thinking" | "streaming" | "preparing_actions";
	error?: string;
	applied?: boolean;
	started: number;
};
type Task = {
	job: Job;
	payload: Record<string, unknown>;
	lane: string;
	controller: AbortController;
	committing: boolean;
};

function limit(value: string | undefined, fallback: number) {
	return Math.min(16, Math.max(1, Math.floor(Number(value)) || fallback));
}

export function createChatJobs(
	commands: ReturnType<typeof createAiChatCommands>,
	history: typeof historyService,
	store: typeof storage,
	isLocal = (model: string) => model.startsWith("ollama/"),
) {
	const tasks = new Map<string, Task>();
	const latest = new Map<string, Job>();
	const listeners = new Map<string, Set<(job: Job) => void>>();
	function publish(job: Job) {
		for (const notify of listeners.get(job.scope) ?? []) {
			try { notify(job); } catch { listeners.get(job.scope)?.delete(notify); }
		}
	}
	const total = limit(process.env.AI_MAX_PARALLEL, 3);
	const limits: Record<string, number> = {
		image: limit(process.env.AI_MAX_IMAGES, 1),
		local: limit(process.env.AI_MAX_LOCAL, 1),
		cloud: total,
	};
	const key = (scope: string, chatId: string) => JSON.stringify([scope, chatId]);
	const busy = (scope: string, chatId: string) => tasks.has(key(scope, chatId));
	let initialized = false;
	function initialize() {
		if (initialized) return;
		const db = store.getDb();
		db.run("CREATE TABLE IF NOT EXISTS ai_pending_jobs (id TEXT PRIMARY KEY, scope TEXT, chat TEXT, started INTEGER)");
		for (const row of db.all<{id:string; scope:string; chat:string; started:number}>("SELECT * FROM ai_pending_jobs")) {
			latest.set(key(row.scope, row.chat), {
				id: row.id, scope: row.scope, chatId: row.chat, started: row.started,
				status: "interrupted", prompt: "", text: "", image: false,
			});
		}
		db.run("DELETE FROM ai_pending_jobs");
		initialized = true;
	}
	function finish(task: Task, status: Job["status"]) {
		const { job } = task;
		if (tasks.get(key(job.scope, job.chatId)) !== task) return;
		job.status = status;
		delete job.phase;
		job.text = "";
		job.prompt = "";
		tasks.delete(key(job.scope, job.chatId));
		publish(job);
		try {
			store.getDb().run("DELETE FROM ai_pending_jobs WHERE id = ?", job.id);
		} catch (error) {
			console.error("AI job cleanup failed", error);
		}
		pump();
	}
	async function run(task: Task) {
		const { job, payload, controller } = task;
		const { scope: campaignSlug, chatId } = job;
		const signal = controller.signal;
		let context: Awaited<ReturnType<typeof history.beginCampaign>> | undefined;
		let failed = true;
		let unchanged = false;
		try {
			const original = await commands.getChat({ campaignSlug, chatId });
			const campaign = campaignSlug !== "bestiary";
			const bundle = campaign ? await store.exportCampaignBundle(campaignSlug, false) : null;
			const snapshot = bundle && JSON.stringify({ meta: bundle.meta, sessions: bundle.sessions, entities: bundle.entities });
			async function beginCommit() {
				if (task.committing) return unchanged;
				signal.throwIfAborted();
				if (campaign) context = await history.beginCampaign(campaignSlug, "ai.apply", { chatId });
				signal.throwIfAborted();
				const current = await commands.getChat({ campaignSlug, chatId });
				if (current.updatedAt !== original.updatedAt || (campaign && !context?.before)) {
					throw new Error("Chat changed during generation.");
				}
				signal.throwIfAborted();
				task.committing = true;
				unchanged = campaign && snapshot === JSON.stringify(context?.before);
				return unchanged;
			}
			signal.throwIfAborted();
			// A rejected preview may lead to another local model call. End the
			// write phase before waiting for the provider again.
			async function beforeRetry() {
				if (!task.committing) return;
				const previous = context;
				context = undefined;
				task.committing = false;
				if (previous) await history.finishCampaign(previous, false);
				signal.throwIfAborted();
			}
			const input = { campaignSlug, chatId, payload, beginCommit, beforeRetry };
			try {
				if (job.image) await commands.generateImage(input);
				else {
					const result = await commands.sendMessage({
						...input, signal,
						onStreamEvent(event) {
							if (signal.aborted) return;
							if (event.type === "delta") {
								job.text = String(event.text || "");
								job.phase = event.replyComplete ? "preparing_actions" : "streaming";
							} else if (event.phase === "thinking" || event.phase === "preparing_actions") {
								job.phase = event.phase;
							} else return;
							publish(job);
						},
					});
					signal.throwIfAborted();
					job.applied = Boolean(result.appliedActionIds?.length);
				}
				failed = false;
			} finally {
				if (context) await history.finishCampaign(context, failed);
			}
			finish(task, "completed");
		} catch (error) {
			if (!signal.aborted) job.error = error instanceof Error ? error.message : String(error);
			finish(task, signal.aborted ? "cancelled" : "failed");
		}
	}
	function pump() {
		const running = [...tasks.values()].filter(t => t.job.status === "running");
		for (const task of tasks.values()) {
			if (running.length >= total) break;
			if (task.job.status !== "queued" || running.filter(t => t.lane === task.lane).length >= limits[task.lane]) continue;
			task.job.status = "running";
			publish(task.job);
			running.push(task);
			void run(task);
		}
	}
	return {
		busy,
		subscribe(scope: string, notify: (job: Job) => void) {
			const group = listeners.get(scope) ?? new Set<(job: Job) => void>();
			group.add(notify);
			listeners.set(scope, group);
			return () => {
				group.delete(notify);
				if (!group.size) listeners.delete(scope);
			};
		},
		list(scope: string) {
			initialize();
			return [...latest.values()].filter(job => job.scope === scope);
		},
		start(scope: string, chatId: string, payload: Record<string, unknown>) {
			initialize();
			if (busy(scope, chatId)) throw Object.assign(new Error("Chat is busy."), { status: 409 });
			if (!payload || !chatId || chatId === "new") throw Object.assign(new Error("Invalid job"), { status: 400 });
			const image = payload.image === true;
			const job: Job = {
				id: randomUUID(), scope, chatId, image, status: "queued", started: Date.now(),
				prompt: String(payload.displayPrompt || payload.content || ""), text: "",
				truncate: String(payload.truncateFromMessageId || ""),
			};
			store.getDb().run("INSERT INTO ai_pending_jobs VALUES (?, ?, ?, ?)", job.id, scope, chatId, job.started);
			const lane = image ? "image" : isLocal(String(payload.model)) ? "local" : "cloud";
			latest.set(key(scope, chatId), job);
			tasks.set(key(scope, chatId), { job, payload, lane, controller: new AbortController(), committing: false });
			pump();
			if (job.status === "queued") publish(job);
			return job;
		},
		cancel(scope: string, id: string) {
			const task = [...tasks.values()].find(t => t.job.id === id && t.job.scope === scope);
			if (task && !task.committing) {
				task.controller.abort();
				finish(task, "cancelled");
			}
			return { cancelled: Boolean(task?.controller.signal.aborted) };
		},
	};
}
