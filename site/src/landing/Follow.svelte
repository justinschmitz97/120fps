<script lang="ts">
  import { demos } from "./content";
  import { FRAME_MS } from "./lag";
  import { COLUMNS, createTrail, ROWS, type Point } from "./trail";

  const LOOP_MS = 2600;
  const slowMs = demos[0].before.ms;

  type Field = ReturnType<typeof createTrail> & { canvas?: HTMLCanvasElement };

  const fields: Field[] = [createTrail(0), createTrail(slowMs)];
  let hand: Point | null = null;
  let light = path(0);

  function path(ms: number): Point {
    const turn = (ms / LOOP_MS) * 2 * Math.PI;
    return { x: 0.5 + 0.38 * Math.sin(turn), y: 0.5 + 0.32 * Math.sin(2 * turn) };
  }

  function paint({ dots, canvas }: Field) {
    const context = canvas?.getContext("2d");
    if (!context) return;
    const { width, height } = context.canvas;
    const pitch = width / COLUMNS;
    context.clearRect(0, 0, width, height);
    context.fillStyle = getComputedStyle(context.canvas).color;
    dots.forEach((brightness, i) => {
      if (brightness < 0.03) return;
      context.globalAlpha = brightness;
      context.beginPath();
      context.arc(((i % COLUMNS) + 0.5) * pitch, (Math.floor(i / COLUMNS) + 0.5) * pitch, pitch * 0.4, 0, 2 * Math.PI);
      context.fill();
    });
  }

  function update(now: number) {
    for (const field of fields) if (field.follow(light, now)) paint(field);
  }

  function follow(event: PointerEvent & { currentTarget: HTMLElement }) {
    const { left, top, width, height } = event.currentTarget.getBoundingClientRect();
    hand = { x: (event.clientX - left) / width, y: (event.clientY - top) / height };
  }

  function run(element: HTMLElement) {
    let request = 0;
    let last = 0;
    const isCalm = matchMedia("(prefers-reduced-motion: reduce)");

    function step(now: number) {
      request = requestAnimationFrame(step);
      const pull = 1 - Math.exp(-(now - last) / 60);
      last = now;
      if (hand) light = hand;
      else if (isCalm.matches) return;
      else {
        const target = path(now);
        light = { x: light.x + (target.x - light.x) * pull, y: light.y + (target.y - light.y) * pull };
      }
      update(now);
    }

    const resizing = new ResizeObserver(() => {
      for (const { canvas } of fields) {
        if (!canvas) continue;
        canvas.width = Math.round(canvas.clientWidth * devicePixelRatio);
        canvas.height = Math.round((canvas.width * ROWS) / COLUMNS);
      }
      if (!isCalm.matches) return;
      // no motion of its own, but the trace of one second still shows the difference
      for (let ms = 0; ms <= 1000; ms += FRAME_MS) {
        light = path(ms);
        update(ms);
      }
    });
    const watching = new IntersectionObserver(([entry]) => {
      cancelAnimationFrame(request);
      if (entry.isIntersecting) request = requestAnimationFrame(step);
    });
    resizing.observe(element);
    watching.observe(element);

    return () => {
      cancelAnimationFrame(request);
      resizing.disconnect();
      watching.disconnect();
    };
  }
</script>

{#snippet field(index: number, ms: string, text: string)}
  <figure class={{ slow: index === 1 }}>
    <div
      class="board"
      aria-hidden="true"
      onpointermove={follow}
      onpointerdown={follow}
      onpointerleave={() => (hand = null)}
    >
      <canvas bind:this={fields[index].canvas}></canvas>
    </div>
    <figcaption><strong>{ms}<small>ms</small></strong>{text}</figcaption>
  </figure>
{/snippet}

<div class="fields" style:--columns={COLUMNS} style:--rows={ROWS} {@attach run}>
  {@render field(0, FRAME_MS.toFixed(1), "Follows you in every picture.")}
  {@render field(1, String(slowMs), `Follows you ${Math.round(1000 / slowMs)} times a second.`)}
</div>

<style>
  .fields {
    display: grid;
    gap: 2.5rem clamp(1.5rem, 4vw, 4rem);
    margin-top: clamp(0rem, 4vw - 2rem, 2rem);
  }

  figure {
    min-width: 0;
    margin: 0;
    color: var(--pass);
  }

  .slow {
    color: var(--fail-strong);
  }

  .board {
    position: relative;
    aspect-ratio: var(--columns) / var(--rows);
    cursor: crosshair;
    touch-action: pan-y;
  }

  .board::before {
    content: "";
    position: absolute;
    inset: 0;
    background: radial-gradient(circle closest-side, oklch(0.25 0 0) 76%, #0000 84%) 0 0 / calc(100% / var(--columns))
      calc(100% / var(--rows));
  }

  canvas {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
  }

  figcaption {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    gap: 0.25rem 1.25rem;
    margin-top: 1.25rem;
    color: var(--ink-dim);
  }

  /* the decimal point of the dot font reads as a plus */
  strong {
    color: var(--pass);
    font: 600 2.25rem / 1 var(--font-text);
    letter-spacing: -0.03em;
  }

  .slow strong {
    color: var(--fail-strong);
  }

  small {
    margin-left: 0.25rem;
    font: 500 var(--text-md) / 1 var(--font-text);
    letter-spacing: 0;
  }

  @media (width >= 48rem) {
    .fields {
      grid-template-columns: 1fr 1fr;
    }
  }
</style>
