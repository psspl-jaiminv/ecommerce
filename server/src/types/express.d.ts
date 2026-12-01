declare global {
  namespace Express {
    interface Request {
      /**
       * Subject of a verified access token. Set by `requireAuth`; read it with
       * `authenticatedUserId(req)` in protected handlers.
       */
      userId?: string
    }
  }
}

export {}
