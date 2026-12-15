// The Move to Trash prompt is in-page: no native dialog makes Cancel the default on every OS (Ruling 133).

export interface PromptText {
  title: string;
  message: string;
  confirm: string;
}

/** The prompt App shows over the window, or null. */
export const pendingTrashPrompt: { current: (PromptText & { resolve: (confirmed: boolean) => void }) | null } = $state({ current: null });

/** Shows the prompt and resolves with the answer. A newer prompt answers an older one Cancel. */
export function askInPage(prompt: PromptText): Promise<boolean> {
  pendingTrashPrompt.current?.resolve(false);
  return new Promise((resolve) => {
    const answer = (confirmed: boolean) => {
      if (pendingTrashPrompt.current?.resolve === answer) pendingTrashPrompt.current = null;
      resolve(confirmed);
    };
    pendingTrashPrompt.current = { ...prompt, resolve: answer };
  });
}
