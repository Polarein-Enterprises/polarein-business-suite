/* The error a server action shows to the person. Its own file so modules that also run in the collab process can throw it. */
export class AppError extends Error {
  constructor(public code: "FORBIDDEN" | "NOT_FOUND" | "VALIDATION" | "CONFLICT" | "LIMIT", message: string) {
    super(message);
  }
}
