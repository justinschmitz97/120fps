export const FRAME_MS = 1000 / 120;
export const framesIn = (ms: number) => Math.ceil(ms / FRAME_MS);
/** the 100 ms that 120fps allows a click or key */
export const FRAMES_ALLOWED = framesIn(100);

/** Reports the time from each click, key or drag step to the next picture on the screen. */
export function recordLag(report: (ms: number) => void) {
  return (element: HTMLElement) => {
    let isWaiting = false;

    function start({ timeStamp }: Event) {
      if (isWaiting) return;
      isWaiting = true;
      requestAnimationFrame(() =>
        setTimeout(() => {
          isWaiting = false;
          report(performance.now() - timeStamp);
        }),
      );
    }

    element.addEventListener("click", start, true);
    element.addEventListener("input", start, true);
    return () => {
      element.removeEventListener("click", start, true);
      element.removeEventListener("input", start, true);
    };
  };
}
