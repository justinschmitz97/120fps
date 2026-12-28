<script lang="ts">
  import CopyButton from "./CopyButton.svelte";

  type Props = { code: string; title: string; kind?: "code" | "diff" | "output" };

  let { code, title, kind = "code" }: Props = $props();

  const NOTABLE = /(\bFAIL\b|\bPASS\b|over budget|[\d.]+× faster than before)/;
  const PLACE = /^src\/\S+:\d+/;

  function tagOf(line: string) {
    if (kind === "diff") return line.startsWith("+") ? "ins" : "del";
    return kind === "output" && PLACE.test(line.trimStart()) ? "mark" : "span";
  }

  const lines = $derived(
    code.split("\n").map((line) => {
      const full = kind === "diff" ? line.slice(1) : line;
      const text = full.trimStart();
      return {
        tag: tagOf(line),
        indent: full.length - text.length,
        parts: kind === "output" ? text.split(NOTABLE) : [text],
      };
    }),
  );
</script>

<figure>
  <figcaption>
    <span>{title}</span>
    {#if kind === "code"}<CopyButton text={code} label="Copy {title}" size="sm" />{/if}
  </figcaption>
  <pre>{#each lines as { tag, indent, parts }}<svelte:element this={tag} class="line" style:--indent={indent}
        >{#each parts as part, i}{#if i % 2}<b class={{ bad: /FAIL|over/.test(part) }}>{part}</b
            >{:else}{part}{/if}{/each}</svelte:element
      >{/each}</pre>
</figure>

<style>
  figure {
    display: grid;
    gap: calc(var(--pitch) * 4);
    min-width: 0;
    margin: 0;
    padding: calc(var(--pitch) * 5) calc(var(--pitch) * 8) calc(var(--pitch) * 8);
    border-radius: calc(var(--pitch) * 10);
    background: var(--panel);
  }

  figcaption {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: calc(var(--pitch) * 4);
    min-height: calc(var(--pitch) * 11);
    color: var(--ink-dim);
    font: 400 var(--text-sm) / 1.4 var(--font-text);
    overflow-wrap: anywhere;
  }

  pre {
    margin: 0;
    color: var(--ink-dim);
    font: 400 var(--text-sm) / calc(var(--pitch) * 8) var(--font-code);
    font-variant-ligatures: none;
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }

  .line {
    position: relative;
    display: block;
    min-height: 1lh;
    padding-inline-start: calc(var(--sign-width, 0px) + var(--indent) * 1ch);
    background: none;
    color: inherit;
    text-decoration: none;
  }

  .line:is(ins, mark) {
    color: var(--ink);
  }

  .line:is(del) {
    color: var(--dot-edge);
  }

  .line:is(ins, del) {
    --sign-width: calc(var(--pitch) * 7);
  }

  /* color only in the dot, so the text stays calm */
  .line:is(ins, del)::before {
    content: "";
    position: absolute;
    top: calc(var(--pitch) * 3);
    left: 0;
    width: calc(var(--pitch) * 2);
    height: calc(var(--pitch) * 2);
    border-radius: 50%;
    background: var(--pass-strong);
  }

  .line:is(del)::before {
    background: var(--fail-strong);
  }

  b {
    color: var(--pass);
    font-weight: 400;
  }

  .bad {
    color: var(--fail);
  }
</style>
