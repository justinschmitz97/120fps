<script lang="ts">
  import { benefits, search } from "./content";

  const [times, finding] = search.before.output.split(/\n\n(?= +1\. )/);
  const [cause, machine] = finding.split(/\n(?=120fps )/);
  const proof = search.after.output.split("\n\n").slice(0, 2).join("\n\n");

  // one session in the terminal, cut where the next benefit begins; the odd pieces of a line are the bright ones
  const parts = [
    { text: `${search.command}\n\n${times}`, bright: /(^npx.+|FAIL|over budget)/ },
    { text: cause, bright: /(^src\/\S+:\d+|~\d+ ms|^→.+)/ },
    { text: machine, bright: /(production build|times of a mid-range phone)/ },
    { text: `${search.command} --vs HEAD\n\n${proof}`, bright: /(^npx.+|PASS|[\d.]+× faster than before)/ },
  ].map(({ text, bright }) =>
    text.split("\n").map((line) => ({
      indent: line.length - line.trimStart().length,
      pieces: line.trimStart().split(bright),
    })),
  );

  const colorOf = (piece: string) =>
    /faster|PASS/.test(piece) ? "good" : /over budget|FAIL/.test(piece) ? "bad" : undefined;
</script>

<ul>
  {#each benefits as { title, text }, i}
    <li>
      <div class="note">
        <h3>{title}</h3>
        <p>{text}</p>
      </div>
      <pre>{#each parts[i] as { indent, pieces }}<span
            class={["line", pieces.length === 1 && "plain"]}
            style:--indent={indent}
            >{#each pieces as piece, j}{#if j % 2}<b class={[colorOf(piece), piece.length < 40 && "short"]}>{piece}</b
                >{:else}{piece}{/if}{/each}</span
          >{/each}</pre>
    </li>
  {/each}
</ul>

<style>
  ul {
    display: grid;
    gap: 3rem;
  }

  li {
    display: grid;
    gap: 1.25rem;
  }

  h3 {
    font-size: clamp(1.375rem, 2.2vw, 1.75rem);
    letter-spacing: -0.02em;
  }

  p {
    margin-top: 0.75rem;
    color: var(--ink-dim);
  }

  pre {
    min-width: 0;
    margin: 0;
    padding: calc(var(--pitch) * 8);
    border-radius: calc(var(--pitch) * 10);
    background: var(--panel);
    color: var(--dot-edge);
    font: 400 var(--text-md) / calc(var(--pitch) * 9) var(--font-code);
    font-variant-ligatures: none;
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }

  .line {
    display: block;
    min-height: 1lh;
    padding-inline-start: calc(var(--indent) * 1ch);
  }

  b {
    color: var(--ink);
    font-weight: 400;
  }

  .good {
    color: var(--pass);
  }

  .bad {
    color: var(--fail);
  }

  /* the columns of the report do not fit on a phone, so only the lines that count stay */
  @media (width < 64rem) {
    pre {
      white-space: normal;
    }

    .line {
      padding-inline-start: 0;
    }

    .plain {
      display: none;
    }
  }

  @media (width >= 64rem) {
    ul {
      gap: 0;
    }

    li {
      grid-template-columns: minmax(0, 2fr) minmax(0, 3fr);
      gap: 0;
    }

    /* the line above a note runs up to the line of the report it is about */
    .note {
      margin-top: calc(var(--pitch) * 13);
      padding: 1rem 3rem 3rem 0;
      border-top: 1px solid var(--key);
    }

    pre {
      padding-inline: calc(var(--pitch) * 12);
      border-radius: 0;
    }

    li:first-child pre {
      border-radius: calc(var(--pitch) * 10) calc(var(--pitch) * 10) 0 0;
    }

    li:last-child pre {
      border-radius: 0 0 calc(var(--pitch) * 10) calc(var(--pitch) * 10);
    }

    .short {
      white-space: nowrap;
    }
  }
</style>
