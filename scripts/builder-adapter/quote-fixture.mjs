export function calculator(discount) {
  return `<!doctype html><html><head><title>Supply quote</title><meta name="dock-state" content="1"></head>
    <body><label>Quantity <input id="units" type="number"></label>
    ${discount?'<label>Discount % <input id="discount" type="number"></label>':""}
    <output></output><script>
    const state = window.dockState?.load() ?? {}
    const total = document.querySelector("output")
    function render(){total.value = "$" + ((state.units || 0) * 12.50 * (1 - (state.discount || 0)/100)).toFixed(2)}
    for (const input of document.querySelectorAll("input")) {
      input.value = state[input.id] ?? ""
      input.oninput = () => { state[input.id] = Number(input.value); window.dockState?.save(state); render() }
    }
    render()
    </script></body></html>`
}
