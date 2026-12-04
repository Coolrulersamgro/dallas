import React, { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, KeyboardAvoidingView, Platform, ScrollView, StyleSheet, Text, TextInput, TouchableOpacity, View } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { supabase } from '../lib/supabase';
import { connectDallasBusiness } from '../lib/dallasCloud';

const OWNER_EMAIL = 'victorotienootieno1234@gmail.com';

export default function CloudAccess({ children }) {
  const [session, setSession] = useState(null);
  const [accessMode, setAccessMode] = useState('admin');
  const [userRole, setUserRole] = useState('offline');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [email, setEmail] = useState(OWNER_EMAIL);
  const [password, setPassword] = useState('');
  const [businessName, setBusinessName] = useState('');
  const [message, setMessage] = useState('');
  const [offline, setOffline] = useState(false);
  const offlineRef = useRef(false);
  const [cachedIdentity, setCachedIdentity] = useState(null);
  useEffect(() => { offlineRef.current = offline; }, [offline]);
  const [networkAvailable, setNetworkAvailable] = useState(true);
  const [identityReady, setIdentityReady] = useState(false);
  const IDENTITY_KEY = 'dallas_cached_identity';

  async function checkNetwork() {
    if (Platform.OS === 'web' && typeof navigator !== 'undefined' && !navigator.onLine) return false;
    try {
      const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
      const timeout = setTimeout(() => controller?.abort(), 4500);
      try {
        const response = await fetch('https://aunjthildubbfpmsozhw.supabase.co/auth/v1/health', { method: 'GET', headers: { apikey: 'sb_publishable_7dpxPYPBgL4v4oMbaKFp6w_40XQFs6U' }, signal: controller?.signal });
        return !!response;
      } finally { clearTimeout(timeout); }
    } catch { return false; }
  }

  async function finishConnection(user, requestedMode = 'admin') {
    const { data: membership, error: memberError } = await supabase
      .from('business_members')
      .select('business_id,role')
      .eq('user_id', user.id)
      .maybeSingle();
    if (memberError) throw memberError;

    if (membership?.business_id) {
      if (requestedMode !== 'auto' && requestedMode === 'admin' && membership.role !== 'owner') throw new Error('This account is not the Dallas admin account. Choose Staff login or use the admin email.');
      if (requestedMode !== 'auto' && requestedMode === 'staff' && !['cashier', 'manager'].includes(membership.role)) throw new Error('This account is not registered as staff. Choose Admin login or ask the owner to create your staff account.');
      setSession({ user });
      setUserRole(membership.role);
      const identity = { userId:user.id, email:user.email || '', phone:user.phone || '', role:membership.role, businessId:membership.business_id };
      setCachedIdentity(identity);
      await AsyncStorage.setItem(IDENTITY_KEY, JSON.stringify(identity));
      await connectDallasBusiness(membership.business_id, membership.role);
      setOffline(true);
      setNetworkAvailable(true);
      return true;
    }

    if (requestedMode !== 'new-owner') throw new Error('This email has no Dallas staff or admin access yet. Ask the business owner to create your staff account.');
    setSession({ user });
    // Only the explicit owner-account registration flow can start a new admin workspace.
    setUserRole('owner');
    // A newly registered owner must not inherit records from another account on this device.
    setBusinessName('');
    setMessage('Your owner account is signed in. Enter your business name to create its secure cloud workspace.');
    return false;
  }

  useEffect(() => {
    let mounted = true;
    supabase.auth.getSession().then(async ({ data, error }) => {
      if (!mounted) return;
      if (error) setMessage(error.message);
      const online = await checkNetwork();
      if (mounted) setNetworkAvailable(online);
      if (data?.session) {
        try { await finishConnection(data.session.user, 'auto'); }
        catch (e) {
          const cachedRaw = await AsyncStorage.getItem(IDENTITY_KEY);
          const cached = cachedRaw ? JSON.parse(cachedRaw) : null;
          if (mounted && cached?.userId === data.session.user.id) {
            setCachedIdentity(cached); setSession(data.session); setUserRole(cached.role || 'offline'); setOffline(true);
            setMessage('Offline mode: your saved Dallas records are available. Changes will sync when internet returns.');
          } else if (mounted) setMessage(e.message || 'Could not connect to Dallas cloud. You can continue offline.');
        }
      } else if (!online && mounted) {
        const cachedRaw = await AsyncStorage.getItem(IDENTITY_KEY);
        const cached = cachedRaw ? JSON.parse(cachedRaw) : null;
        if (cached?.userId) { setCachedIdentity(cached); setUserRole(cached.role || 'offline'); setOffline(true); }
        else setOffline(true);
      }
      if (mounted) { setIdentityReady(true); setLoading(false); }
    });
    const { data: listener } = supabase.auth.onAuthStateChange((_event, nextSession) => {
      if (mounted) setSession(nextSession);
    });
    let active = true;
    const refreshNetwork = async () => {
      const online = await checkNetwork();
      if (!active || !mounted) return;
      setNetworkAvailable(online);
      if (online && offlineRef.current) {
        const { data } = await supabase.auth.getSession();
        if (data?.session) {
          try { await finishConnection(data.session.user, 'auto'); setMessage('Online mode restored. Dallas is syncing your records.'); }
          catch { setMessage('Internet is back, but cloud sync is still reconnecting. Your local records remain safe.'); }
        } else { setOffline(false); setMessage('Internet connection restored. Sign in to connect your Dallas account.'); }
      }
      if (!online && !offlineRef.current) { setOffline(true); setMessage('No internet connection. Dallas has switched to offline mode.'); }
    };
    const interval = setInterval(refreshNetwork, 8000);
    if (Platform.OS === 'web' && typeof window !== 'undefined') {
      window.addEventListener('online', refreshNetwork); window.addEventListener('offline', refreshNetwork);
    }
    return () => { mounted = false; active = false; clearInterval(interval); if (Platform.OS === 'web' && typeof window !== 'undefined') { window.removeEventListener('online', refreshNetwork); window.removeEventListener('offline', refreshNetwork); } listener?.subscription?.unsubscribe(); };
  }, [accessMode]);

  async function signIn() {
    if (!email.trim() || !password) return setMessage('Enter your email and password.');
    setBusy(true); setMessage('');
    try {
      const identifier=email.trim().toLowerCase();
      if (!/^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$/.test(identifier)) throw new Error('Enter the email address created for this account.');
      const { data, error } = await supabase.auth.signInWithPassword({ email: identifier, password });
      if (error) throw error;
      await finishConnection(data.user, accessMode);
    } catch (e) { setMessage(e.message || 'Sign-in failed. Check your details and internet connection.'); }
    finally { setBusy(false); }
  }

  async function signUp() {
    const signupEmail = email.trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(signupEmail)) return setMessage('Enter a valid owner email address.');
    if (password.length < 8) return setMessage('Use a password with at least 8 characters.');
    setBusy(true); setMessage('');
    try {
      const { data, error } = await supabase.auth.signUp({ email: signupEmail, password });
      if (error) throw error;
      if (data.session) await finishConnection(data.user, 'new-owner');
      else setMessage('Account request submitted. Check the owner email inbox, verify the address, then return and sign in.');
    } catch (e) { setMessage(e.message || 'Account registration failed.'); }
    finally { setBusy(false); }
  }

  async function createBusiness() {
    if (!businessName.trim()) return setMessage('Enter your business name.');
    setBusy(true); setMessage('');
    try {
      const previousData = await AsyncStorage.getItem('dallas_data');
      const backupKey = 'dallas_backup_before_new_owner_' + Date.now();
      if (previousData) {
        await AsyncStorage.setItem(backupKey, previousData);
        await AsyncStorage.setItem('dallas_last_new_owner_backup', backupKey);
      }
      const cleanData = {
        transactions: [], categories: [], budgets: [], goals: [], debts: [], debtHistory: [],
        notifications: [], recurring: [], done: [], products: [], customers: [], suppliers: [],
        invoices: [], purchases: [], menuItems: [], cashierSales: [], deletedOrders: [],
        business: { name: businessName.trim(), phone: '', email: '', address: '', taxPin: '' },
      };
      await AsyncStorage.setItem('dallas_data', JSON.stringify(cleanData));
      await AsyncStorage.removeItem('dallas_sync_state');
      let data;
      try {
        const result = await supabase.rpc('create_dallas_business', { p_name: businessName.trim() });
        if (result.error) throw result.error;
        data = result.data;
      } catch (creationError) {
        if (previousData !== null) await AsyncStorage.setItem('dallas_data', previousData);
        else await AsyncStorage.removeItem('dallas_data');
        throw creationError;
      }
      await connectDallasBusiness(data, 'owner');
      setUserRole('owner');
      setOffline(true);
    } catch (e) { setMessage(e.message || 'Could not create the Dallas workspace.'); }
    finally { setBusy(false); }
  }

  async function signOut() {
    await supabase.auth.signOut();
    await AsyncStorage.removeItem('dallas_sync_state');
    await AsyncStorage.removeItem(IDENTITY_KEY);
    setCachedIdentity(null);
    setSession(null);
    setUserRole('offline');
    setOffline(false);
    setLoading(false);
    setPassword('');
    setMessage('Signed out of cloud access. Your local Dallas records remain on this device.');
  }

  if (offline) return React.cloneElement(children, { onSignOut: signOut, userRole, userEmail: session?.user?.email || cachedIdentity?.email || '', userPhone: session?.user?.phone || cachedIdentity?.phone || '', userId: session?.user?.id || cachedIdentity?.userId || '' });
  if (loading) return <View style={styles.center}><ActivityIndicator size="large" color="#123B2D" /><Text style={styles.muted}>Preparing Dallas…</Text></View>;

  return (
    <KeyboardAvoidingView style={styles.root} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
        <Text style={styles.logo}>Dallas</Text>
        <Text style={styles.heading}>Your business, across devices.</Text>
        <Text style={styles.copy}>Choose how you want to enter Dallas. Staff login details must be created by the business admin.</Text>
        {!session && <View style={styles.modeRow}>
          <TouchableOpacity onPress={() => { setAccessMode('admin'); setMessage(''); }} style={[styles.modeButton, accessMode === 'admin' && styles.modeActive]}><Text style={[styles.modeText, accessMode === 'admin' && styles.modeTextActive]}>Enter as Admin</Text></TouchableOpacity>
          <TouchableOpacity onPress={() => { setAccessMode('staff'); setMessage(''); }} style={[styles.modeButton, accessMode === 'staff' && styles.modeActive]}><Text style={[styles.modeText, accessMode === 'staff' && styles.modeTextActive]}>Enter as Staff</Text></TouchableOpacity>
        </View>}
        {session && userRole === 'owner' ? (
          <>
            <Text style={styles.label}>BUSINESS NAME</Text>
            <TextInput value={businessName} onChangeText={setBusinessName} placeholder="Enter your business name" style={styles.input} />
            <TouchableOpacity disabled={busy} onPress={createBusiness} style={styles.primary}><Text style={styles.primaryText}>{busy ? 'Please wait…' : 'Create cloud workspace'}</Text></TouchableOpacity>
            <TouchableOpacity disabled={busy} onPress={signOut} style={styles.secondary}><Text style={styles.secondaryText}>Sign out</Text></TouchableOpacity>
          </>
        ) : (
          <>
            <Text style={styles.label}>{accessMode === 'admin' ? 'ADMIN EMAIL ADDRESS' : 'STAFF EMAIL ADDRESS'}</Text>
            <TextInput value={email} onChangeText={setEmail} keyboardType="email-address" autoCapitalize="none" autoCorrect={false} placeholder={accessMode === 'admin' ? 'admin@example.com' : 'staff@example.com'} style={styles.input} />
            <Text style={styles.label}>PASSWORD</Text>
            <TextInput value={password} onChangeText={setPassword} secureTextEntry autoCapitalize="none" style={styles.input} />
            <TouchableOpacity disabled={busy} onPress={signIn} style={styles.primary}><Text style={styles.primaryText}>{busy ? 'Please wait…' : 'Sign in'}</Text></TouchableOpacity>
            {accessMode === 'admin' && <TouchableOpacity disabled={busy} onPress={signUp} style={styles.secondary}><Text style={styles.secondaryText}>Create admin account</Text></TouchableOpacity>}
          </>
        )}
        {!!message && <Text style={styles.message}>{message}</Text>}
        <TouchableOpacity onPress={() => setOffline(true)} style={styles.offline}><Text style={styles.offlineText}>Continue using Dallas offline</Text></TouchableOpacity>
        <Text style={styles.foot}>{networkAvailable ? 'Internet detected' : 'No internet detected · Offline mode'}</Text>
        <Text style={styles.foot}>Creating a new owner workspace starts with empty business records. Any records previously stored on this device are backed up separately and are not copied into the new business.</Text>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  root:{flex:1,backgroundColor:'#F5F7F2'},
  center:{flex:1,alignItems:'center',justifyContent:'center',backgroundColor:'#F5F7F2',gap:12},
  content:{flexGrow:1,justifyContent:'center',padding:24,maxWidth:520,width:'100%',alignSelf:'center'},
  logo:{fontSize:36,fontWeight:'900',color:'#123B2D',textAlign:'center'},
  heading:{fontSize:22,fontWeight:'900',color:'#123B2D',textAlign:'center',marginTop:10},
  copy:{fontSize:14,color:'#66736A',textAlign:'center',lineHeight:21,marginTop:10,marginBottom:20},
  label:{fontSize:11,fontWeight:'900',color:'#66736A',marginTop:12,marginBottom:5},
  input:{backgroundColor:'white',borderColor:'#DCE5DC',borderWidth:1,borderRadius:10,padding:14,fontSize:16,color:'#173D2B'},
  modeRow:{flexDirection:'row',gap:10,marginBottom:12},
  modeButton:{flex:1,borderWidth:1,borderColor:'#C9D8CC',padding:13,borderRadius:10,alignItems:'center',backgroundColor:'white'},
  modeActive:{backgroundColor:'#123B2D',borderColor:'#123B2D'},
  modeText:{color:'#123B2D',fontWeight:'800'},
  modeTextActive:{color:'white'},
  primary:{backgroundColor:'#123B2D',padding:15,borderRadius:10,alignItems:'center',marginTop:18},
  primaryText:{color:'white',fontWeight:'900'},
  secondary:{borderWidth:1,borderColor:'#123B2D',padding:14,borderRadius:10,alignItems:'center',marginTop:10},
  secondaryText:{color:'#123B2D',fontWeight:'800'},
  message:{color:'#A34B35',fontSize:13,lineHeight:19,marginTop:14,textAlign:'center'},
  offline:{padding:14,alignItems:'center',marginTop:14},
  offlineText:{color:'#123B2D',fontWeight:'800',textDecorationLine:'underline'},
  foot:{fontSize:11,color:'#7B877E',lineHeight:17,textAlign:'center',marginTop:8},
});
