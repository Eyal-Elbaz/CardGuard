import { observeCardFields } from "./detection";

observeCardFields((snapshot) => {
  document.dispatchEvent(
    new CustomEvent("cardguard:scan", {
      detail: snapshot,
    }),
  );
});
