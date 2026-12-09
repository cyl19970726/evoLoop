declare module "markdown-it" {
  interface Token { children: Token[] | null; type: string; tag: string; info: string; content: string; attrGet(name: string): string | null; attrSet(name: string, value: string): void }
  export default class MarkdownIt {
    constructor(options?: { html?: boolean; linkify?: boolean; breaks?: boolean });
    options: Record<string, unknown>;
    validateLink: (url: string) => boolean;
    renderer: { render(tokens: Token[], options: Record<string, unknown>, env: object): string; rules: Record<string, (tokens: Token[], index: number) => string> };
    parseInline(source: string, env: object): Token[];
    parse(source: string, env: object): Token[];
    linkify: { set(options: { fuzzyLink?: boolean; fuzzyEmail?: boolean; fuzzyIP?: boolean }): unknown };
    disable(name: string): this;
  }
}
