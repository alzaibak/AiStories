'use strict';

const { Op } = require('sequelize');

/** Sous-ensemble des opérateurs réellement utilisés par le balayage et la file. */
function matches(value, condition) {
  if (condition && typeof condition === 'object' && !Array.isArray(condition) && !(condition instanceof Date)) {
    if (Object.prototype.hasOwnProperty.call(condition, Op.ne) && value === condition[Op.ne]) return false;
    if (Object.prototype.hasOwnProperty.call(condition, Op.lte)) {
      if (value === null || value === undefined) return false;
      if (new Date(value).getTime() > new Date(condition[Op.lte]).getTime()) return false;
    }
    if (Object.prototype.hasOwnProperty.call(condition, Op.in) && !condition[Op.in].includes(value)) return false;
    return true;
  }
  return value === condition;
}

function rowMatches(row, where) {
  if (!where) return true;
  if (where[Op.or]) return where[Op.or].some((clause) => rowMatches(row, clause));
  return Object.entries(where).every(([field, condition]) => matches(row[field], condition));
}

function decorate(row, rows) {
  row.update = async function update(values) {
    Object.assign(row, values);
    return row;
  };
  row.destroy = async function destroy() {
    const index = rows.indexOf(row);
    if (index >= 0) rows.splice(index, 1);
    return 1;
  };
  return row;
}

function fakeModel(rows = []) {
  let nextId = rows.reduce((max, row) => Math.max(max, Number(row.id) || 0), 0);
  const model = {
    rows,
    seed(values) {
      nextId += 1;
      const row = decorate({ id: nextId, ...values }, rows);
      rows.push(row);
      return row;
    },
    async findAll({ where, limit } = {}) {
      const matched = rows.filter((row) => rowMatches(row, where));
      if (limit) return matched.slice(0, limit);
      return matched;
    },
    async findOne({ where } = {}) {
      return rows.find((row) => rowMatches(row, where)) || null;
    },
    async count({ where } = {}) {
      return rows.filter((row) => rowMatches(row, where)).length;
    },
    async create(values) {
      return model.seed(values);
    }
  };
  return model;
}

module.exports = { fakeModel, rowMatches };
