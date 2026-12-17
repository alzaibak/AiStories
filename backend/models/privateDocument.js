const { DataTypes } = require('sequelize');
const sequelize = require('../config/database');

const id = {
  type: DataTypes.INTEGER,
  primaryKey: true,
  autoIncrement: true
};

const PrivateDocument = sequelize.define('PrivateDocument', {
  id,
  entityType: {
    type: DataTypes.ENUM('order', 'return', 'customer'),
    allowNull: false
  },
  entityId: { type: DataTypes.INTEGER, allowNull: false },
  fileName: { type: DataTypes.STRING(255), allowNull: false },
  storageKey: { type: DataTypes.STRING(512), allowNull: false, unique: true },
  mimeType: {
    type: DataTypes.STRING(150),
    allowNull: false,
    defaultValue: 'application/octet-stream'
  },
  fileSize: { type: DataTypes.BIGINT, allowNull: false },
  uploadedBy: {
    type: DataTypes.INTEGER,
    allowNull: true,
    references: { model: 'users', key: 'id' },
    onDelete: 'SET NULL'
  }
}, {
  timestamps: true,
  tableName: 'private_documents',
  indexes: [
    { fields: ['entityType', 'entityId'] },
    { fields: ['uploadedBy'] }
  ]
});

module.exports = { PrivateDocument };
