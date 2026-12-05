/** Minimal logger interface so tests can inject a silent or spying logger. */
export interface Logger {
  info(message: string): void;
  warn(message: string): void;
  error(message: string, err?: unknown): void;
}

export const consoleLogger: Logger = {
  info: (message) => console.log(`[drift] ${message}`),
  warn: (message) => console.warn(`[drift] ${message}`),
  error: (message, err) => console.error(`[drift] ${message}`, err ?? ""),
};

export const silentLogger: Logger = {
  info: () => {},
  warn: () => {},
  error: () => {},
};
