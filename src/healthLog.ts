// What the job board providers answered while the app ran, for the check
// in `@absolutejs/job-sources/health`, per provider (`greenhouse`, `lever`, `ashby`).
//
// The log is per process and lives on `globalThis` under a registered symbol,
// so every bundled entry point shares one log. Only provider names and
// outcome kinds are kept: never a board, listing or response body.

export type JobSourcesHealthSeries = "boards";

export type JobSourcesFailureKind =
  | "busy"
  | "configuration"
  | "conflict"
  | "credentials"
  | "down"
  | "error"
  | "full"
  | "permission"
  | "protocol"
  | "quota"
  | "readonly"
  | "rejected"
  | "schema"
  | "timeout"
  | "unsafe";

export type JobSourcesHealthEvent = {
  at: number;
  key: string;
  kind: JobSourcesFailureKind | "success";
  ok: boolean;
};

export type JobSourcesHealthCounts = { failed: number; ok: number };

type JobSourcesHealthLog = {
  counts: Map<string, Map<number, JobSourcesHealthCounts>>;
  lastSuccess: Map<string, number>;
  series: Map<JobSourcesHealthSeries, JobSourcesHealthEvent[]>;
};

const MINUTE = 60_000;
const RETENTION_MS = 60 * MINUTE;
const MAX_EVENTS = 500;
const MAX_KEYS = 1_000;
const SUCCESS_SPACING_MS = 1_000;
const STATE = Symbol.for("@absolutejs/job-sources/health-log");

const isLog = (value: unknown): value is JobSourcesHealthLog =>
  value instanceof Object &&
  Reflect.get(value, "series") instanceof Map &&
  Reflect.get(value, "lastSuccess") instanceof Map;

const sharedLog = () => {
  const existing: unknown = Reflect.get(globalThis, STATE);
  if (isLog(existing)) return existing;
  const fresh: JobSourcesHealthLog = {
    counts: new Map(),
    lastSuccess: new Map(),
    series: new Map(),
  };
  Reflect.set(globalThis, STATE, fresh);
  return fresh;
};

const log = sharedLog();

const capped = <Key>(entries: {
  size: number;
  delete: (key: Key) => boolean;
  keys: () => Iterable<Key>;
}) => {
  for (const key of entries.keys()) {
    if (entries.size <= MAX_KEYS) return;
    entries.delete(key);
  }
};

const count = (
  name: string,
  added: Partial<JobSourcesHealthCounts>,
  when: number,
) => {
  let minutes = log.counts.get(name);
  if (!minutes) {
    minutes = new Map();
    log.counts.set(name, minutes);
    capped(log.counts);
  }
  const minute = Math.floor(when / MINUTE) * MINUTE;
  let counts = minutes.get(minute);
  if (!counts) {
    counts = { failed: 0, ok: 0 };
    minutes.set(minute, counts);
    for (const at of minutes.keys())
      if (at < when - RETENTION_MS) minutes.delete(at);
  }
  counts.failed += added.failed ?? 0;
  counts.ok += added.ok ?? 0;
};

const append = (series: JobSourcesHealthSeries, event: JobSourcesHealthEvent) => {
  const events = log.series.get(series) ?? [];
  events.push(event);
  if (events.length >= MAX_EVENTS * 2) events.splice(0, MAX_EVENTS);
  log.series.set(series, events);
};

/** Success events are spaced a second apart, but the first one after a failure
 *  is always kept: "in a row" must mean nothing worked in between. */
export const recordJobSourcesSuccess = (
  series: JobSourcesHealthSeries,
  key: string,
  when = Date.now(),
) => {
  const name = `${series}:${key}`;
  count(name, { ok: 1 }, when);
  const last = log.lastSuccess.get(name);
  if (last !== undefined && when - last < SUCCESS_SPACING_MS) return;
  log.lastSuccess.set(name, when);
  capped(log.lastSuccess);
  append(series, { at: when, key, kind: "success", ok: true });
};

export const recordJobSourcesProblem = (
  series: JobSourcesHealthSeries,
  key: string,
  kind: JobSourcesFailureKind,
  when = Date.now(),
) => {
  const name = `${series}:${key}`;
  count(name, { failed: 1 }, when);
  log.lastSuccess.delete(name);
  append(series, { at: when, key, kind, ok: false });
};

const read = (value: unknown, name: string): unknown =>
  value instanceof Object ? Reflect.get(value, name) : undefined;

const MAX_CAUSES = 5;
const causesOf = (error: unknown) => {
  const chain: unknown[] = [];
  for (
    let link = error;
    link instanceof Object &&
    chain.length < MAX_CAUSES &&
    !chain.includes(link);
    link = read(link, "cause")
  ) {
    chain.push(link);
    // fetch reports a host with several addresses as an AggregateError whose
    // reasons are in `errors`, not `cause`.
    const errors = read(link, "errors");
    if (Array.isArray(errors))
      for (const each of errors.slice(0, MAX_CAUSES))
        if (each instanceof Object && !chain.includes(each)) chain.push(each);
  }
  return chain;
};

const statusOf = (error: unknown) => {
  for (const name of ["status", "statusCode", "httpStatus"]) {
    const value = Number(read(error, name));
    if (Number.isInteger(value) && value >= 100 && value < 600) return value;
  }
  // The AWS SDK keeps it in $metadata.
  for (const nested of [
    read(read(error, "response"), "status"),
    read(read(error, "$metadata"), "httpStatusCode"),
  ]) {
    const value = Number(nested);
    if (Number.isInteger(value) && value >= 100 && value < 600) return value;
  }
  return Number.NaN;
};

/* Postgres reports a five-character SQLSTATE: in `code` (node-postgres,
 * postgres.js) or `errno` (Bun's SQL). */
const sqlStateOf = (error: unknown) =>
  [read(error, "code"), read(error, "errno")].find(
    (value): value is string =>
      typeof value === "string" && /^[0-9A-Z]{5}$/u.test(value),
  );

const SQL_STATES: ReadonlyArray<[RegExp, JobSourcesFailureKind]> = [
  [/^28P01$|^28000$/u, "credentials"],
  [/^42P01$|^42703$|^42883$/u, "schema"],
  [/^42501$/u, "permission"],
  [/^25006$/u, "readonly"],
  [/^57014$/u, "timeout"],
  [/^53100$/u, "full"],
  [/^53/u, "busy"],
  [/^08|^57P0[123]$/u, "down"],
  [/^40001$|^40P01$/u, "conflict"],
];

const FAILURE_KINDS: ReadonlySet<string> = new Set<JobSourcesFailureKind>([
  "busy",
  "configuration",
  "conflict",
  "credentials",
  "down",
  "error",
  "full",
  "permission",
  "protocol",
  "quota",
  "readonly",
  "rejected",
  "schema",
  "timeout",
  "unsafe",
]);

/** The property an adapter sets on an error (or its cause) to say what kind of
 *  failure it is, when only the adapter knows. */
export const JOB_SOURCES_FAILURE = "jobSourcesFailure";

/**
 * An error that says its kind, for an adapter to throw (or pass as `cause`).
 * Only the name and the kind are read; the message never reaches the log.
 */
export const jobSourcesFailure = (
  kind: JobSourcesFailureKind,
  message = "Job board request failed",
  options: { cause?: unknown; name?: string } = {},
): Error & { jobSourcesFailure: JobSourcesFailureKind } => {
  const error = new Error(
    message,
    options.cause === undefined ? undefined : { cause: options.cause },
  );
  if (options.name) error.name = options.name;
  return Object.assign(error, { jobSourcesFailure: kind });
};

/* Redis answers with an error word first: NOAUTH, READONLY, OOM... */
const REDIS: ReadonlyArray<[RegExp, JobSourcesFailureKind]> = [
  [/^(?:NOAUTH|WRONGPASS)\b/u, "credentials"],
  [/^NOPERM\b/u, "permission"],
  [/^READONLY\b/u, "readonly"],
  [/^OOM\b/u, "full"],
  [/^(?:LOADING|BUSY|TRYAGAIN|MASTERDOWN|CLUSTERDOWN)\b/u, "busy"],
];

/* A filesystem store's errno codes, and S3's error names (the AWS SDK puts
 * them in `name` and `Code`). */
const CODES: Readonly<Record<string, JobSourcesFailureKind>> = {
  AccessDenied: "permission",
  CredentialsProviderError: "credentials",
  EACCES: "permission",
  EBUSY: "busy",
  EDQUOT: "full",
  EMFILE: "busy",
  ENFILE: "busy",
  ENOSPC: "full",
  EPERM: "permission",
  EROFS: "readonly",
  ExpiredToken: "credentials",
  InvalidAccessKeyId: "credentials",
  InvalidToken: "credentials",
  NoSuchBucket: "configuration",
  SignatureDoesNotMatch: "credentials",
  SlowDown: "busy",
  ThrottlingException: "busy",
};

const kindOf = (error: unknown): JobSourcesFailureKind => {
  const hinted = read(error, JOB_SOURCES_FAILURE);
  if (typeof hinted === "string" && FAILURE_KINDS.has(hinted))
    return hinted as JobSourcesFailureKind;
  const state = sqlStateOf(error);
  const known = state && SQL_STATES.find(([pattern]) => pattern.test(state));
  if (known) return known[1];
  for (const name of ["code", "errno", "name", "Code"]) {
    const value = read(error, name);
    if (typeof value === "string" && Object.hasOwn(CODES, value))
      return CODES[value] ?? "error";
  }
  const message = read(error, "message");
  const redis =
    typeof message === "string" &&
    REDIS.find(([pattern]) => pattern.test(message));
  if (redis) return redis[1];
  const text = [
    read(error, "name"),
    read(error, "code"),
    read(error, "errno"),
    read(error, "message"),
  ]
    .filter((part) => typeof part === "string")
    .join(" ");
  const status = statusOf(error);
  if (
    /TimeoutError|ETIMEDOUT|timed? ?out/iu.test(text) ||
    status === 408 ||
    status === 504
  )
    return "timeout";
  if (
    (status >= 500 && status < 600) ||
    /ECONNREFUSED|ECONNRESET|ENOTFOUND|EAI_AGAIN|EPIPE|fetch failed|unable to connect|Connection terminated|connection closed/iu.test(
      text,
    )
  )
    return "down";
  if (
    status === 401 ||
    status === 403 ||
    /unauthori[sz]ed|forbidden|invalid api key|password authentication failed/iu.test(
      text,
    )
  )
    return "credentials";
  if (status === 429) return "busy";
  if (status >= 400 && status < 500) return "rejected";
  return "error";
};

/** The first cause that says more than "it failed". */
export const jobSourcesFailureKind = (error: unknown): JobSourcesFailureKind =>
  causesOf(error)
    .map(kindOf)
    .find((kind) => kind !== "error") ?? "error";

export const recordJobSourcesFailure = (
  series: JobSourcesHealthSeries,
  key: string,
  error: unknown,
) => recordJobSourcesProblem(series, key, jobSourcesFailureKind(error));

export const jobSourcesCounts = (
  series: JobSourcesHealthSeries,
  key: string,
  since: number,
) => {
  const total: JobSourcesHealthCounts = { failed: 0, ok: 0 };
  for (const [minute, counts] of log.counts.get(`${series}:${key}`) ?? []) {
    if (minute + MINUTE <= since) continue;
    total.failed += counts.failed;
    total.ok += counts.ok;
  }
  return total;
};

export const jobSourcesHealthEvents = (series: JobSourcesHealthSeries) => {
  const oldest = Date.now() - RETENTION_MS;
  return (log.series.get(series) ?? []).filter((event) => event.at >= oldest);
};

/** Forget everything recorded, for tests. */
export const clearJobSourcesHealthLog = () => {
  log.counts.clear();
  log.lastSuccess.clear();
  log.series.clear();
};
