import type { CorsOptions } from "cors";
import type { ErrorRequestHandler } from "express";

type Environment = Record<string, string | undefined>;

export function frontendOrigins(environment: Environment = process.env): Set<string> {
  const allowedOrigins = new Set<string>();
  const configuredOrigins = [
    environment.FRONTEND_URL,
    ...(environment.FRONTEND_URLS || "").split(","),
  ].filter((origin): origin is string => Boolean(origin?.trim()));

  for (const configuredOrigin of configuredOrigins) {
    allowedOrigins.add(new URL(configuredOrigin.trim()).origin);
  }

  if (environment.NODE_ENV !== "production") {
    allowedOrigins.add("http://localhost:3000");
    allowedOrigins.add("http://127.0.0.1:3000");
  }

  return allowedOrigins;
}

export function createCorsOptions(environment: Environment = process.env): CorsOptions {
  const allowedOrigins = frontendOrigins(environment);

  return {
    exposedHeaders: ["X-Request-ID"],
    origin: (origin, callback) => callback(null, !origin || allowedOrigins.has(origin)),
  };
}

export const errorHandler: ErrorRequestHandler = (error, _req, res, _next) => {
  const status = Number.isInteger(error?.status) && error.status >= 400 && error.status <= 599
    ? error.status
    : 500;
  const message = status === 413
    ? "Request body too large"
    : status === 400
      ? "Invalid request"
      : "Something went wrong";

  res.status(status).json({ errors: [{ message }] });
};
