<script lang="ts">
  import { createElement, type ComponentType } from "react";
  import { createRoot } from "react-dom/client";

  let { component }: { component: ComponentType } = $props();

  function mountReact(element: HTMLElement) {
    const root = createRoot(element);
    root.render(createElement(component));
    return () => root.unmount();
  }
</script>

<div {@attach mountReact}></div>
