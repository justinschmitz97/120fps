<script lang="ts">
  import { demos } from "./content";

  const SLOW_PART = "slow interfaces";
  const PARTS = ["We", "code", SLOW_PART, "faster", "than", "ever."];
  const slowMs = demos[0].before.ms;
  const BEGIN_MS = 600;
  const SWEEP_MS_PER_EM = 120;

  /** `force` is 0 when no hand is near */
  type Hand = { x: number; y: number; force: number };
  type Letter = { element: HTMLElement; isSlow: boolean; x: number; y: number };

  let pointer: { x: number; y: number } | null = null;
  let wake = () => {};

  function follow(event: PointerEvent & { currentTarget: HTMLElement }) {
    const { left, top } = event.currentTarget.getBoundingClientRect();
    pointer = { x: event.clientX - left, y: event.clientY - top };
    wake();
  }

  function push({ element, x, y }: Letter, hand: Hand, size: number) {
    const dx = (x - hand.x) / size;
    const dy = (y - hand.y) / size;
    const lift = hand.force * Math.exp(-(dx * dx) / 0.6 - (dy * dy) / 0.5);
    element.style.transform = lift < 0.005 ? "" : `translateY(${-0.3 * lift}em) rotate(${dx * lift * 16}deg)`;
  }

  function run(headline: HTMLElement) {
    const isCalm = matchMedia("(prefers-reduced-motion: reduce)");
    let letters: Letter[] = [];
    let lines: number[] = [];
    let size = 0;
    let request = 0;
    let last = 0;
    let sweptMs: number | null = null;
    let fast: Hand = { x: 0, y: 0, force: 0 };
    let slow = fast;
    let slowAt = 0;

    /** a hand that strokes over each line once, until the visitor takes over */
    function sweep() {
      if (sweptMs === null) return null;
      const reach = 1.5 * size;
      const way = headline.clientWidth + 2 * reach;
      const covered = (sweptMs / SWEEP_MS_PER_EM) * size;
      const line = Math.floor(covered / way);
      if (line >= lines.length) return null;
      return { x: (covered % way) - reach, y: lines[line] };
    }

    function step(now: number) {
      // a page that is busy after loading delays the hand, it does not skip letters
      const since = Math.min(Math.max(0, now - last), 50);
      last = now;
      if (sweptMs !== null) sweptMs += since;
      const pull = 1 - Math.exp(-since / 50);
      const stroke = sweep();
      const hand = pointer ?? stroke;
      const isArriving = pointer && fast.force < 0.05;
      const { x, y } = hand ?? fast;
      fast = {
        x: stroke || isArriving ? x : fast.x + (x - fast.x) * pull,
        y: stroke || isArriving ? y : fast.y + (y - fast.y) * pull,
        force: stroke ? 1 : fast.force + ((hand ? 1 : 0) - fast.force) * pull,
      };
      if (now - slowAt >= slowMs) {
        slow = fast;
        slowAt = now;
      }
      for (const letter of letters) push(letter, letter.isSlow ? slow : fast, size);

      const isResting = !hand && fast.force < 0.005 && slow.force < 0.005;
      request = isResting ? 0 : requestAnimationFrame(step);
    }

    wake = () => {
      if (pointer) sweptMs = null;
      if (request || isCalm.matches) return;
      last = performance.now();
      request = requestAnimationFrame(step);
    };

    const resizing = new ResizeObserver(() => {
      size = parseFloat(getComputedStyle(headline).fontSize);
      letters = [...headline.querySelectorAll<HTMLElement>(".letter")].map((element) => ({
        element,
        isSlow: element.closest(".slow") !== null,
        x: element.offsetLeft + element.offsetWidth / 2,
        y: element.offsetTop + element.offsetHeight / 2,
      }));
      lines = [...new Set(letters.map(({ y }) => y))];
    });
    resizing.observe(headline);

    const begin = setTimeout(() => {
      if (pointer) return;
      sweptMs = 0;
      wake();
    }, BEGIN_MS);

    return () => {
      clearTimeout(begin);
      cancelAnimationFrame(request);
      resizing.disconnect();
    };
  }
</script>

<h1>
  <span class="visually-hidden">{PARTS.join(" ")}</span>
  <span
    class="letters"
    aria-hidden="true"
    onpointermove={follow}
    onpointerdown={follow}
    onpointerleave={() => (pointer = null)}
    {@attach run}
  >
    {#each PARTS as part}
      <span class={["part", { slow: part === SLOW_PART }]}>
        {#each part as letter}<span class="letter">{letter}</span>{/each}
      </span>{" "}
    {/each}
  </span>
</h1>

<style>
  /* the W has 0.04em of empty space on its left, which shows at this size */
  h1 {
    margin-left: -0.03em;
    font: 600 var(--headline) / 1 var(--font-text);
    letter-spacing: -0.04em;
  }

  .letters {
    position: relative;
    display: block;
    cursor: default;
    touch-action: pan-y;
  }

  .part {
    display: inline-block;
    white-space: nowrap;
  }

  .letter {
    display: inline-block;
    white-space: pre;
    transform-origin: 50% 100%;
  }
</style>
