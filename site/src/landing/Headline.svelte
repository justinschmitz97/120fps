<script lang="ts">
  import { demos } from "./content";

  const LINES = ["We code", "slow interfaces", "faster than ever."];
  const isSlow = (line: string) => line === LINES[1];
  const slowMs = demos[0].before.ms;
  const BEGIN_MS = 500;

  function flip(letter: Element, line: string, delay = 0) {
    if (letter.getAnimations().length || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const turn = (degrees: number) => `perspective(3em) rotateX(${degrees}deg)`;
    // a slow letter shows three steps of each half and never the edge, where it would be gone
    const [away, back] = isSlow(line) ? ["steps(3, end)", "steps(3, start)"] : ["ease-in", "ease-out"];
    letter.animate(
      [
        { transform: turn(0), easing: away },
        { transform: turn(-90), offset: 0.5 },
        { transform: turn(90), offset: 0.5, easing: back },
        { transform: turn(0) },
      ],
      { duration: isSlow(line) ? 6 * slowMs : 600, delay },
    );
  }

  /** The letters of a board do not turn in order. The slow ones only start when the app gets to them. */
  const delayOf = (i: number, line: string) => BEGIN_MS + (isSlow(line) ? (i % 2) * slowMs : ((i * 5) % 7) * 45);
</script>

<h1>
  <span class="visually-hidden">{LINES.join(" ")}</span>
  {#each LINES as line}
    <span class="line" aria-hidden="true">
      {#each line as letter, i}
        <span
          class="place"
          role="presentation"
          onpointerenter={(event) => flip(event.currentTarget.firstElementChild!, line)}
        >
          <span class="letter" {@attach (element) => flip(element, line, delayOf(i, line))}>{letter}</span>
        </span>
      {/each}
    </span>
  {/each}
</h1>

<style>
  /* the W has 0.04em of empty space on its left, which shows at this size */
  h1 {
    margin-left: -0.03em;
    font: 600 var(--headline) / 1 var(--font-text);
    letter-spacing: -0.04em;
    white-space: nowrap;
    cursor: default;
  }

  .line {
    display: block;
  }

  /* the place keeps its size while the letter turns, so the pointer does not lose it */
  .place,
  .letter {
    display: inline-block;
    white-space: pre;
  }
</style>
