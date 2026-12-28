<script lang="ts">
  let { name }: { name: string } = $props();

  let isMissing = $state(false);

  function startDemo(element: HTMLElement) {
    let isGone = false;
    let stop: (() => void) | undefined;
    // React and the demos are most of the code of this page, so they only load when one is needed
    import("../demos").then(
      ({ start }) => {
        if (!isGone) stop = start(element, name);
      },
      () => (isMissing = true),
    );
    return () => {
      isGone = true;
      stop?.();
    };
  }
</script>

{#if isMissing}
  <p>This example did not load. Reload the page to try again.</p>
{:else}
  <div {@attach startDemo}></div>
{/if}
