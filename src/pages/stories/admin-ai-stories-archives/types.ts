export type ArchiveType = 'achat' | 'abonnement';

export type ArchiveListItem = {
  id: number;
  numero_commande: string;
  date_paiement: string | null;
  date_archivage: string | null;
  client_nom: string | null;
  client_email: string | null;
  type_commande: ArchiveType;
  prix_total: string | number;
  devise: string;
  date_suppression_autorisee: string | null;
  supprimable: boolean;
  numero_facture: string | null;
  facture_disponible: boolean;
};

export type BackupDetails = {
  ok: boolean;
  reason?: string | null;
  lastBackup: string | null;
  local: { ok: boolean; lastBackup: string | null };
  remote: { configured: boolean; ok: boolean; remote: string | null; lastBackup: string | null };
  archiveCountsMatch: boolean | null;
  archiveCountsSkipped?: boolean | null;
};

export type IneligibleEntry = {
  id: number;
  numero_commande?: string | null;
  raison?: string;
  date_suppression_autorisee?: string | null;
};

export type ArchiveListResponse = {
  items: ArchiveListItem[];
  total: number;
  page: number;
  limit: number;
  lastBackup: BackupDetails;
};

export type ArchiveDetailResponse = {
  commande: ArchiveListItem & {
    statut: string | null;
    historique_statuts: Array<Record<string, unknown>>;
    adresse_facturation: Record<string, unknown> | null;
    plan_ou_produit: unknown;
    mode_paiement: string | null;
    reference_transaction: string | null;
    date_conservation_fin: string | null;
    archive_par: string | null;
    snapshot: Record<string, unknown> | null;
  };
  paiements: Array<Record<string, unknown>>;
  factures: Array<Record<string, unknown>>;
  consentements: Array<Record<string, unknown>>;
  retractations: Array<Record<string, unknown>>;
  resiliations: Array<Record<string, unknown>>;
};
