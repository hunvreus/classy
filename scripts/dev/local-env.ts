// The launcher has already loaded the allowlisted settings. Prevent dotenv
// from importing unrelated deployment secrets during server initialization.
export function config() {}
