const group = (value, decimals, thousands, decimal) => {
  const parts = (value / 100).toFixed(decimals).split('.');
  const whole = parts[0].replace(/(\d)(?=(\d\d\d)+(?!\d))/g, `$1${thousands}`);
  return parts[1] ? whole + decimal + parts[1] : whole;
};

export function formatMoney(cents, format) {
  const template = format || window.theme?.moneyFormat || '{{amount}}';
  return template.replace(/\{\{\s*(\w+)\s*\}\}/, (_, key) => {
    switch (key) {
      case 'amount_no_decimals': return group(cents, 0, ',', '.');
      case 'amount_with_comma_separator': return group(cents, 2, '.', ',');
      case 'amount_no_decimals_with_comma_separator': return group(cents, 0, '.', ',');
      case 'amount_with_apostrophe_separator': return group(cents, 2, "'", '.');
      default: return group(cents, 2, ',', '.');
    }
  });
}
