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
    merged.set(arrayKey(item, key), item);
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

export async function connectDallasBusiness(businessId, role) {
  const meta = { businessId, role };
  await AsyncStorage.setItem(SYNC_KEY, JSON.stringify(meta));
  const raw = await AsyncStorage.getItem(DATA_KEY);
  const local = raw ? JSON.parse(raw) : {};
  return syncDallasSnapshot(local);
}
