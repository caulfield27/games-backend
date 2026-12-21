interface CustomError extends Error{
    status?: number;
    /** Per-field validation messages, returned as `errors` in the response. */
    errors?: Record<string, string>;
}

export {CustomError};
