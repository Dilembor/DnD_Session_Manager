import type { NextFunction, Request, RequestHandler, Response } from "express";
import "../types/express.d.ts";

export interface ValidationIssue {
	path: string;
	message: string;
	code: string;
}

export type RequestValidator = (
	value: unknown,
	path?: string,
) => ValidationIssue[];

export class RequestValidationError extends Error {
	status: number;
	code: string;
	details: ValidationIssue[];

	constructor(issues: ValidationIssue[], message = "Invalid request payload.") {
		super(message);
		this.name = "RequestValidationError";
		this.status = 400;
		this.code = "INVALID_REQUEST";
		this.details = Array.isArray(issues) ? issues : [];
	}
}

export function validationIssue(
	path: unknown,
	message: unknown,
	code = "invalid_value",
): ValidationIssue {
	return {
		path: String(path || "body"),
		message: String(message || "Invalid value."),
		code,
	};
}

export function createRequestValidationError(
	issues: ValidationIssue[],
	message?: string,
): RequestValidationError {
	return new RequestValidationError(issues, message);
}

export function assertValidRequest<T = Record<string, unknown>>(
	value: unknown,
	validator: RequestValidator,
	path = "body",
): T {
	const issues = validator(value, path);
	if (issues.length > 0) {
		throw createRequestValidationError(issues);
	}
	return value as T;
}

export function validateBody(validator: RequestValidator): RequestHandler {
	return (req: Request, _res: Response, next: NextFunction) => {
		try {
			req.validatedBody = assertValidRequest(
				req.body,
				validator,
				"body",
			);
			next();
		} catch (error) {
			next(error);
		}
	};
}
