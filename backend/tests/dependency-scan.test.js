const test = require('node:test');
const assert = require('node:assert/strict');

const {
  evaluateAudit,
  vulnerabilityCounts
} = require('../../scripts/dependency-scan.cjs');

function auditReport(vulnerabilities) {
  return {
    auditReportVersion: 2,
    metadata: {
      vulnerabilities: {
        info: 0,
        low: 0,
        moderate: 0,
        high: 0,
        critical: 0,
        ...vulnerabilities
      }
    }
  };
}

test('le scan des dépendances applique les seuils production et développement', () => {
  const productionHigh = evaluateAudit(auditReport({ high: 1 }), { productionOnly: true });
  assert.equal(productionHigh.passed, false);
  assert.equal(productionHigh.blocking, 1);

  const devHigh = evaluateAudit(auditReport({ high: 1 }), { productionOnly: false });
  assert.equal(devHigh.passed, true, 'une vulnérabilité haute de développement ne bloque que la production');

  const devCritical = evaluateAudit(auditReport({ critical: 1 }), { productionOnly: false });
  assert.equal(devCritical.passed, false);
  assert.equal(devCritical.blocking, 1);

  const moderateOnly = evaluateAudit(auditReport({ moderate: 3 }), { productionOnly: true });
  assert.equal(moderateOnly.passed, true);
  assert.deepEqual(vulnerabilityCounts(auditReport({ moderate: 3 })), {
    info: 0,
    low: 0,
    moderate: 3,
    high: 0,
    critical: 0
  });
});

test('un rapport npm audit incomplet est refusé', () => {
  assert.equal(vulnerabilityCounts({}), null);
  assert.throws(
    () => evaluateAudit({ metadata: {} }),
    /métadonnées de vulnérabilités absentes/
  );
});
