/**
 * CSV helpers for admin exports.
 *
 * Spreadsheet apps evaluate cells that start with =, +, -, @, tab or CR even
 * when the cell is quoted. Prefix such cells with an apostrophe so exported
 * reader data can never become a formula (OWASP CSV injection).
 */
function neutralizeFormula(text) {
  return /^\s*[=+\-@\t\r]/.test(text) ? `'${text}` : text;
}

function csvCell(value) {
  const text = neutralizeFormula(String(value ?? '').replace(/\r?\n/g, ' '));
  return `"${text.replace(/"/g, '""')}"`;
}

function toCsv(rows) {
  return rows.map((row) => row.map(csvCell).join(',')).join('\n');
}

module.exports = { csvCell, toCsv, neutralizeFormula };
