import AsyncStorage from '@react-native-async-storage/async-storage';
import { supabase } from './supabase';

const DATA_KEY = 'dallas_data';
const SYNC_KEY = 'dallas_sync_state';
let syncInProgress = false;

const arrayKey = (item, key) => {
  if (item && typeof item === 'object') return item.id ?? item.name ?? JSON.stringify(item);
  return String(item);
};

function mergeArray(remote = [], local = [], key) {
  const merged = new Map();
  [...(Array.isArray(remote) ? remote : []), ...(Array.isArray(local) ? local : [])].forEach((item) => {
    const id = arrayKey(item, key);
    const previous = merged.get(id);
    if (!previous) {
      merged.set(id, item);
      return;
    }
    const previousTime = Date.parse(previous?.updatedAt || previous?.updated_at || previous?.modifiedAt || '') || 0;
    const itemTime = Date.parse(item?.updatedAt || item?.updated_at || item?.modifiedAt || '') || 0;
    if (itemTime > previousTime) {
      merged.set(id, item);
      return;
    }
    if (key === 'debts' || key === 'debtHistory') {
      const amount = Math.max(Number(previous.amount || 0), Number(item.amount || 0));
      const paid = Math.min(amount, Math.max(Number(previous.paid || 0), Number(item.paid || 0)));
      const unique = (a = [], b = []) => [...new Map([...(a || []), ...(b || [])].map((value) => [arrayKey(value, key), value])).values()];
      merged.set(id, {
        ...previous, ...item, amount, paid,
        status: amount - paid <= 0.009 ? 'paid' : 'pending',
        payments: unique(previous.payments, item.payments),
        saleIds: [...new Set([...(previous.saleIds || []), ...(item.saleIds || [])])],
        invoiceIds: [...new Set([...(previous.invoiceIds || []), ...(item.invoiceIds || [])])],
        orderHistory: unique(previous.orderHistory, item.orderHistory),
      });
      return;
    }
    if (key === 'cashierSales') {
      const total = Math.max(Number(previous.total || 0), Number(item.total || 0));
      const paid = Math.max(Number(previous.paid || 0), Number(item.paid || 0));
      const paymentHistory = [...new Map([...(previous.paymentHistory || []), ...(item.paymentHistory || [])].map((payment) => [arrayKey(payment, key), payment])).values()];
      merged.set(id, { ...previous, ...item, total, paid, balance: Math.max(0, total - paid), paymentHistory });
      return;
    }
    if (key === 'notifications') {
      merged.set(id, { ...previous, ...item, read: !!(previous.read || item.read) });
      return;
    }
    merged.set(id, item);
  });
  return [...merged.values()];
}

export function mergeDallasData(remote = {}, local = {}) {
  const merged = { ...remote, ...local };
  const keys = new Set([...Object.keys(remote || {}), ...Object.keys(local || {})]);
  keys.forEach((key) => {
    if (Array.isArray(remote?.[key]) || Array.isArray(local?.[key])) {
      merged[key] = mergeArray(remote?.[key], local?.[key], key);
    }
  });
  // Deletion tombstones must win over every copy of a debt, including
  // stale cloud snapshots and debts reconstructed from credit cashier sales.
  const deletedDebts = Array.isArray(merged.deletedDebts) ? merged.deletedDebts : [];
  const isDeletedDebt = (debt = {}) => deletedDebts.some((deleted) => {
    const deletedIds = new Set([
      deleted?.id,
      deleted?.cashierSaleId,
      ...(deleted?.saleIds || []),
      ...(deleted?.invoiceIds || []),
      deleted?.invoiceId,
    ].filter(Boolean).map(String));
    const debtIds = [
      debt?.id,
      debt?.cashierSaleId,
      ...(debt?.saleIds || []),
      ...(debt?.invoiceIds || []),
      debt?.invoiceId,
    ].filter(Boolean).map(String);
    return debtIds.some((id) => deletedIds.has(id));
  });
  merged.debts = (merged.debts || []).filter((debt) => !isDeletedDebt(debt));
  merged.debtHistory = (merged.debtHistory || []).filter((debt) => !isDeletedDebt(debt));
  merged.cashierSales = (merged.cashierSales || []).filter((sale) =>
    !(sale?.saleType === 'credit' && isDeletedDebt({ id: 'pos-credit-' + sale.id, cashierSaleId: sale.id, saleIds: [sale.id] }))
  );

  merged.business = {
    ...(remote?.business || {}),
    ...(local?.business || {}),
  };
  if ((!local?.business?.name || local.business.name === 'My Business') && remote?.business?.name) {
    merged.business.name = remote.business.name;
  }
  return merged;
}

export async function syncDallasSnapshot(localData) {
  if (syncInProgress) return null;
  syncInProgress = true;
  try {
    const [{ data: userData, error: userError }, rawMeta] = await Promise.all([
      supabase.auth.getUser(),
      AsyncStorage.getItem(SYNC_KEY),
    ]);
    if (userError || !userData?.user) return null;
    const meta = rawMeta ? JSON.parse(rawMeta) : null;
    if (!meta?.businessId) return null;

    for (let attempt = 0; attempt < 4; attempt += 1) {
      const { data: remote, error: readError } = await supabase
        .from('business_snapshots')
        .select('payload,revision')
        .eq('business_id', meta.businessId)
        .single();
      if (readError) throw readError;

      const merged = mergeDallasData(remote?.payload || {}, localData || {});
      const { data: result, error: syncError } = await supabase.rpc('sync_dallas_snapshot', {
        p_business_id: meta.businessId,
        p_payload: merged,
        p_expected_revision: Number(remote.revision),
      });
      if (syncError) throw syncError;

      if (result?.ok) {
        await AsyncStorage.multiSet([
          [SYNC_KEY, JSON.stringify({ ...meta, revision: Number(result.revision), lastSyncedAt: new Date().toISOString() })],
          [DATA_KEY, JSON.stringify(merged)],
        ]);
        return { data: merged, revision: Number(result.revision) };
      }
    }
    throw new Error('Dallas could not finish syncing because another device kept updating the records. Please try again.');
  } finally {
    syncInProgress = false;
  }
}

async function pruneDallasBackups(keep = 3) {
  const keys = await AsyncStorage.getAllKeys();
  const backups = keys
    .filter((key) => key.startsWith('dallas_backup_before_cloud_'))
    .sort((a, b) => Number(b.slice('dallas_backup_before_cloud_'.length)) - Number(a.slice('dallas_backup_before_cloud_'.length)));
  const remove = backups.slice(Math.max(0, keep));
  if (remove.length) await AsyncStorage.multiRemove(remove);
}

export async function connectDallasBusiness(businessId, role) {
  const meta = { businessId, role };
  const raw = await AsyncStorage.getItem(DATA_KEY);
  if (raw) {
    try {
      const lastBackupKey = await AsyncStorage.getItem('dallas_last_cloud_backup');
      const lastBackup = lastBackupKey ? await AsyncStorage.getItem(lastBackupKey) : null;
      if (lastBackup !== raw) {
        await pruneDallasBackups(2);
        const backupKey = 'dallas_backup_before_cloud_' + Date.now();
        try {
          await AsyncStorage.setItem(backupKey, raw);
        } catch (storageError) {
          // If device storage is nearly full, keep the newest backup and retry once.
          await pruneDallasBackups(1);
          await AsyncStorage.setItem(backupKey, raw);
        }
        await AsyncStorage.setItem('dallas_last_cloud_backup', backupKey);
        await pruneDallasBackups(3);
      } else {
        await pruneDallasBackups(3);
      }
    } catch (backupError) {
      // A backup failure must not block sign-in or cloud sync; the active local
      // dallas_data record remains untouched.
    }
  }
  await AsyncStorage.setItem(SYNC_KEY, JSON.stringify(meta));
  const local = raw ? JSON.parse(raw) : {};
  return syncDallasSnapshot(local);
}
