import { BlockingCycleError } from "@work-graph/graph";
import type { FastifyError, FastifyInstance } from "fastify";
import { ZodError } from "zod";

export interface EngineErrorBody {
  error: {
    code: string;
    message: string;
    details: Record<string, unknown>;
  };
}

export class HttpError extends Error {
  constructor(
    readonly statusCode: number,
    readonly code: string,
    message: string,
    readonly details: Record<string, unknown> = {},
  ) {
    super(message);
    this.name = "HttpError";
  }
}

export function engineError(
  statusCode: number,
  code: string,
  message: string,
  details: Record<string, unknown> = {},
): EngineErrorBody {
  return { error: { code, message, details } };
}

export function notFound(resource: string, id: string | number): HttpError {
  return new HttpError(
    404,
    "NOT_FOUND",
    `${resource} ${String(id)} was not found.`,
    { resource, id },
  );
}

export function validationError(
  message: string,
  issues: readonly { path: (string | number)[]; message: string }[],
): HttpError {
  return new HttpError(400, "VALIDATION_ERROR", message, { issues });
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function normalizedError(error: unknown): {
  statusCode: number;
  body: EngineErrorBody;
} {
  if (error instanceof HttpError) {
    return {
      statusCode: error.statusCode,
      body: engineError(
        error.statusCode,
        error.code,
        error.message,
        error.details,
      ),
    };
  }

  if (error instanceof ZodError) {
    return {
      statusCode: 400,
      body: engineError(400, "VALIDATION_ERROR", "Request validation failed.", {
        issues: error.issues.map((issue) => ({
          path: issue.path.map((segment) =>
            typeof segment === "number" ? segment : String(segment),
          ),
          message: issue.message,
        })),
      }),
    };
  }

  if (error instanceof BlockingCycleError) {
    return {
      statusCode: 409,
      body: engineError(
        409,
        "BLOCKING_CYCLE",
        "The edge would create a blocking cycle.",
        { cycles: error.cycles },
      ),
    };
  }

  if (isObject(error) && typeof error.code === "string") {
    if (
      error.code === "SQLITE_CONSTRAINT_PRIMARYKEY" ||
      error.code === "SQLITE_CONSTRAINT_UNIQUE"
    ) {
      return {
        statusCode: 409,
        body: engineError(
          409,
          "CONFLICT",
          "A record with the same unique values already exists.",
        ),
      };
    }

    if (error.code === "SQLITE_CONSTRAINT_FOREIGNKEY") {
      return {
        statusCode: 400,
        body: engineError(
          400,
          "VALIDATION_ERROR",
          "A referenced record does not exist.",
          {
            issues: [
              {
                path: [],
                message: "A referenced record does not exist.",
              },
            ],
          },
        ),
      };
    }
  }

  const fastifyError = error as Partial<FastifyError>;
  const statusCode =
    typeof fastifyError.statusCode === "number" ? fastifyError.statusCode : 500;

  if (statusCode === 404) {
    return {
      statusCode,
      body: engineError(404, "NOT_FOUND", "Route was not found.", {
        resource: "route",
      }),
    };
  }

  if (statusCode === 405) {
    return {
      statusCode,
      body: engineError(405, "METHOD_NOT_ALLOWED", "Method is not allowed."),
    };
  }

  if (statusCode === 413) {
    return {
      statusCode,
      body: engineError(413, "PAYLOAD_TOO_LARGE", "Request body is too large."),
    };
  }

  if (
    fastifyError.code === "FST_ERR_CTP_INVALID_JSON_BODY" ||
    fastifyError.code === "FST_ERR_CTP_EMPTY_JSON_BODY"
  ) {
    return {
      statusCode: 400,
      body: engineError(
        400,
        "INVALID_JSON",
        "Request body must be valid JSON.",
      ),
    };
  }

  if (fastifyError.code === "FST_ERR_CTP_INVALID_MEDIA_TYPE") {
    return {
      statusCode: 415,
      body: engineError(
        415,
        "UNSUPPORTED_MEDIA_TYPE",
        "Content-Type must be application/json.",
      ),
    };
  }

  return {
    statusCode: 500,
    body: engineError(500, "INTERNAL_ERROR", "Internal engine error."),
  };
}

export function installErrorHandler(app: FastifyInstance): void {
  app.setErrorHandler((error, request, reply) => {
    const normalized = normalizedError(error);

    if (normalized.statusCode >= 500) {
      // The cause goes in the record: a 500 whose log says only "Internal engine
      // error" leaves the stack nowhere, which is how a 500 becomes unreproducible.
      request.log.error(
        { err: error, code: normalized.body.error.code },
        "Unhandled engine request error",
      );
    }

    return reply
      .code(normalized.statusCode)
      .send(normalized.body satisfies EngineErrorBody);
  });
}
