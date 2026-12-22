const tabs = document.querySelector(".demo-tabs");
const buttons = [...tabs.querySelectorAll("button")];
const panels = buttons.map((button) => document.getElementById(button.dataset.panel));

function selectTab(index, focus = false) {
  buttons.forEach((button, position) => {
    const selected = position === index;
    button.setAttribute("aria-selected", String(selected));
    button.tabIndex = selected ? 0 : -1;
    panels[position].hidden = !selected;
  });
  if (focus) buttons[index].focus();
}

tabs.setAttribute("role", "tablist");
buttons.forEach((button, index) => {
  const panel = panels[index];
  button.setAttribute("role", "tab");
  button.setAttribute("aria-controls", panel.id);
  panel.setAttribute("role", "tabpanel");
  panel.setAttribute("aria-labelledby", button.id);
  panel.tabIndex = 0;
  button.addEventListener("click", () => selectTab(index));
  button.addEventListener("keydown", (event) => {
    const last = buttons.length - 1;
    const destination = {
      ArrowRight: index === last ? 0 : index + 1,
      ArrowLeft: index === 0 ? last : index - 1,
      Home: 0,
      End: last,
    }[event.key];
    if (destination === undefined) return;
    event.preventDefault();
    selectTab(destination, true);
  });
});
selectTab(0);
tabs.hidden = false;

const correction = document.getElementById("correct-payment");
const invoiceCents = 2000;
const originalPaymentCents = 1975;
const formatDollars = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });

correction.addEventListener("click", () => {
  const corrected = correction.getAttribute("aria-pressed") === "false";
  const paid = corrected ? invoiceCents : originalPaymentCents;
  document.getElementById("paid").textContent = formatDollars.format(paid / 100);
  document.getElementById("amount").textContent = formatDollars.format((invoiceCents - paid) / 100);
  document.getElementById("result-label").textContent = corrected ? "all three invoices match" : "outstanding on A102";
  correction.setAttribute("aria-pressed", String(corrected));
  correction.textContent = corrected ? "Reset example" : "Apply correction";
});
correction.hidden = false;
