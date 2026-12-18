import "express";

declare global {
	namespace Express {
		interface Request {
			campaignSlug?: string;
			validatedBody?: unknown;
			validatedQuery?: unknown;
			validatedParams?: unknown;
			historyContext?: unknown;
			realtimeClientId?: string;
		}
	}
}

export {};
