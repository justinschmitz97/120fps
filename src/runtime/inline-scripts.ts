/** A server sends inline scripts with the page, which runs each once. One that React writes into the page never runs. */
const own = Object.getOwnPropertyDescriptor(Element.prototype, "innerHTML") as PropertyDescriptor;
const ran = new Set<string>();
Object.defineProperty(HTMLScriptElement.prototype, "innerHTML", {
  ...own,
  set(this: HTMLScriptElement, code: string) {
    own.set?.call(this, code);
    const isData = /json|text\/(?!javascript)/.test(this.type) || /^\s*[[{]/.test(code);
    if (isData || ran.has(code)) return;
    ran.add(code);
    try {
      // In the page's own scope, as a script has it.
      (0, eval)(code);
    } catch {
      // An error in it leaves a page as it is; whoever needs what it sets says so.
    }
  },
});
export {};
