/**
 * `@nevrlabs/strata/compiler` — the compiler contract's types (design v0.8
 * §8.2, O10, L15, L17). Types only: the package exports no runtime code here.
 *
 * A project's compiler lives at `strata/compiler.ts` in its source repository
 * and may import this module type-only. Everything it puts is validated by
 * trusted code before one write; the compile is all-or-nothing and capped.
 */

export interface Compiler {
  /** Contract version; the runner checks this before executing the file. */
  readonly api: 1;
  /** Compile one resolved source snapshot into content. Throw to fail the whole compile. */
  compile(ctx: CompilerContext): Promise<void>;
}

export interface CompilerContext {
  /** Non-secret view of what is being compiled; resolved before any write. */
  readonly source: {
    readonly kind: 'github' | 'upload';
    /** "owner/name" or the upload label. */
    readonly name: string;
    /** Immutable commit sha, or the upload tree's hash. */
    readonly commit: string;
    /** Every selected file at that commit. */
    readonly files: ReadonlyMap<string, Uint8Array>;
  };
  /** Content sinks. Paths are source-relative ("guide/intro.md"). */
  readonly pages: { put(path: string, page: PageInput): void };
  /** Attachments of those pages. */
  readonly files: { put(path: string, file: FileInput): void };
  /** The only network access; the credential is injected by the runner, never visible here. */
  fetch(
    url: string,
    init?: {
      readonly method?: 'GET' | 'HEAD';
      readonly headers?: Readonly<Record<string, string>>;
      readonly body?: string;
    },
  ): Promise<{
    readonly status: number;
    readonly headers: Readonly<Record<string, string>>;
    text(): Promise<string>;
    bytes(): Promise<Uint8Array>;
  }>;
  /** Bounded, redacted log; becomes the build log tail. */
  log(...values: readonly unknown[]): void;
}

export interface PageInput {
  /** Required, trimmed non-empty. */
  readonly title: string;
  /** Markdown as data, never MDX, never executable. */
  readonly body_md: string;
  /** Optional; absent = top level. Invalid is a compile error. */
  readonly level?: number;
  /** Optional integer. */
  readonly order?: number;
  /** Optional, ≤ 1000 characters. */
  readonly description?: string;
  /** False/absent = published. */
  readonly draft?: boolean;
}

export interface FileInput {
  /** ≤ 1 MB; sniffed by the trusted side, not by the program. */
  readonly bytes: Uint8Array;
  /** Advisory; the host sniffs. */
  readonly type?: string;
}

/** One page a compiler puts, as the validated batch carries it. */
export interface CompilePage {
  /** Source-relative path, e.g. "guide/intro.md"; `index.md` maps to its directory. */
  readonly path: string;
  readonly title: string;
  readonly body_md: string;
  readonly level?: number;
  readonly order?: number;
  readonly description?: string;
  readonly draft?: boolean;
}

/**
 * The batch a compiler returns through the ingest (design §8.2). Posted to
 * `POST /_strata/admin/compile` on the site (or relayed through the control
 * plane's `/_strata/c/registry/builds/<id>/ingest`); capped at 50 pages.
 */
export interface CompileBatch {
  /** The project's slug; every derived page path must belong to it (L10). */
  readonly project: string;
  /** The commit the source was read at; carried in every `compile_import` audit row. */
  readonly source_commit: string;
  /** The compiler file's SHA-256; carried in every `compile_import` audit row. */
  readonly compiler_sha256: string;
  readonly pages: readonly CompilePage[];
}
