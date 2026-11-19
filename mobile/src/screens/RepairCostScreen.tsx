// ═══════════════════════════════════════════════════════════════
// ResQDrive v2 — REPAIR COST SCREEN (Modernized)
// All imports, logic, state, handlers preserved identically.
// Only JSX structure + StyleSheet updated: dark glassmorphism theme.
// ═══════════════════════════════════════════════════════════════
import React, { useState, useEffect } from 'react';
import {
  View,
  Text,
  StyleSheet,
  TouchableOpacity,
  ScrollView,
  ActivityIndicator,
  FlatList,
  Alert,
  StatusBar,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import api, { API_URL } from '../api/axios';
import { documentDirectory, writeAsStringAsync } from 'expo-file-system/legacy';
import * as Sharing from 'expo-sharing';
import { useToast } from '../components/ui/Toast';
import { ConfirmDialog } from '../components/ui';
import { colors, darkColors, tints } from '../theme/tokens';


interface LineItem {
  partTag: string;
  damageType: string;
  action: 'repair' | 'replace';
  laborCost: { min: number; max: number };
  partsCost: { min: number; max: number };
  partsSource: 'groq_ai' | 'gemini_ai' | 'pakwheels_scrape' | 'olx_scrape' | 'fallback_default' | string;
  lineTotal: { min: number; max: number };
}

interface CostReport {
  id: string;
  userId: string;
  incidentId?: string;
  vehicleId?: string;
  totalMinCostPkr: number;
  totalMaxCostPkr: number;
  lineItems: LineItem[];
  pdfUrl?: string;
  createdAt: string;
  vehicle?: {
    make: string;
    model: string;
    year: number;
    licensePlate: string;
  };
}

export default function RepairCostScreen({ route, navigation }: any) {
  const toast = useToast();
  const incidentId = route?.params?.incidentId;
  const reportId = route?.params?.reportId;
  const assessmentIds = route?.params?.assessmentIds;

  const [activeSegment, setActiveSegment] = useState<'details' | 'history'>('details');
  const [report, setReport] = useState<CostReport | null>(null);
  const [history, setHistory] = useState<CostReport[]>([]);
  
  // Loading & Error states
  const [isLoading, setIsLoading] = useState(false);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [isSharing, setIsSharing] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const [hasGenerated, setHasGenerated] = useState(false);

  // Phase 8: ConfirmDialog state for destructive delete
  const [deleteDialogVisible, setDeleteDialogVisible] = useState(false);
  const [pendingDeleteId, setPendingDeleteId] = useState<string | null>(null);

  useEffect(() => {
    const hasParams = Boolean(incidentId || (assessmentIds && assessmentIds.length > 0));
    if (reportId) {
      loadReport(reportId);
    } else if (hasParams && !hasGenerated) {
      setHasGenerated(true);
      generateEstimate();
    } else if (!report && !hasParams) {
      setActiveSegment('history');
    }
  }, [incidentId, reportId, assessmentIds, hasGenerated]);

  useEffect(() => {
    if (activeSegment === 'history') {
      fetchHistory();
    }
  }, [activeSegment]);

  const generateEstimate = async () => {
    setIsLoading(true);
    setErrorMsg(null);
    try {
      const response = await api.post('/repair-cost/estimate', { incidentId, assessmentIds });
      setReport(response.data);
      setActiveSegment('details');
    } catch (err: any) {
      const serverMsg = err.response?.data?.message;
      setErrorMsg(serverMsg || 'Failed to generate repair cost estimate. Please check connections.');
    } finally {
      setIsLoading(false);
    }
  };

  const loadReport = async (id: string) => {
    setIsLoading(true);
    setErrorMsg(null);
    try {
      const response = await api.get(`/repair-cost/report/${id}`);
      setReport(response.data);
      setActiveSegment('details');
    } catch (err: any) {
      setErrorMsg('Failed to load the requested repair cost report.');
    } finally {
      setIsLoading(false);
    }
  };

  const fetchHistory = async () => {
    setHistoryLoading(true);
    setErrorMsg(null);
    try {
      const response = await api.get('/repair-cost/history');
      setHistory(response.data);
    } catch (err: any) {
      setErrorMsg('Failed to retrieve past repair cost reports.');
    } finally {
      setHistoryLoading(false);
    }
  };
const handleShareReport = async () => {
  if (!report) return;
  setIsSharing(true);
  try {
    const isAvailable = await Sharing.isAvailableAsync();
    if (!isAvailable) {
      Alert.alert('Not Supported', 'Sharing is not available on this device.');
      return;
    }

    // api.get triggers the auth interceptor automatically
    const response = await api.get(
      `/repair-cost/report/${report.id}/pdf`,
      { responseType: 'arraybuffer' }
    );

    // Convert arraybuffer to base64
    const bytes = new Uint8Array(response.data);
    let binary = '';
    for (let i = 0; i < bytes.byteLength; i++) {
      binary += String.fromCharCode(bytes[i]);
    }
    const base64Data = btoa(binary);

    const fileUri = `${documentDirectory}ResQDrive_Report_${report.id}.pdf`;
 await writeAsStringAsync(fileUri, base64Data, {
  encoding: 'base64',
});

    await Sharing.shareAsync(fileUri, {
      mimeType: 'application/pdf',
      dialogTitle: 'Share Repair Cost Report',
      UTI: 'com.adobe.pdf',
    });
  } catch (err: any) {
    Alert.alert(
      'Sharing Failed',
      err.message || 'Could not share the report.'
    );
  } finally {
    setIsSharing(false);
  }
};
  const getPartName = (tag: string) => {
    return tag.toUpperCase().replace('_', ' ');
  };

  const handleDeleteReport = (id: string) => {
    // Phase 8: replaced destructive Alert.alert with ConfirmDialog primitive
    setPendingDeleteId(id);
    setDeleteDialogVisible(true);
  };

  const handleConfirmDeleteReport = async () => {
    setDeleteDialogVisible(false);
    if (!pendingDeleteId) return;
    try {
      const id = pendingDeleteId;
      await api.delete(`/repair-cost/report/${id}`);
      setHistory((prev) => prev.filter((item) => item.id !== id));
      if (report?.id === id) {
        setReport(null);
      }
    } catch (err) {
      toast.error('Failed to delete report.');
    } finally {
      setPendingDeleteId(null);
    }
  };

  const renderHistoryCard = ({ item }: { item: CostReport }) => {
    const formattedDate = new Date(item.createdAt).toLocaleDateString(undefined, {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
    });

    const carText = item.vehicle 
      ? `${item.vehicle.year} ${item.vehicle.make} ${item.vehicle.model}`
      : 'Reference Vehicle';

    return (
      <View style={styles.historyCardContainer}>
        <TouchableOpacity 
          style={styles.historyCardMain}
          onPress={() => {
            loadReport(item.id);
          }}
          activeOpacity={0.7} accessibilityRole="button"
        >
          <View style={styles.historyCardHeader}>
            <View style={{ flexDirection: 'row', alignItems: 'center' }}>
              <Ionicons name="car-sport-outline" size={18} color={colors.danger[500]} style={{ marginRight: 6 }} />
              <Text style={styles.historyCarName} allowFontScaling={true} maxFontSizeMultiplier={1.5}>{carText}</Text>
            </View>
            <Text style={styles.historyDateText} allowFontScaling={true} maxFontSizeMultiplier={1.5}>{formattedDate}</Text>
          </View>

          <View style={styles.historyCostBlock}>
            <Text style={styles.historyCostLabel} allowFontScaling={true} maxFontSizeMultiplier={1.5}>ESTIMATED RANGE</Text>
            <Text style={styles.historyCostText} allowFontScaling={true} maxFontSizeMultiplier={1.5}>
              PKR {item.totalMinCostPkr.toLocaleString()} – {item.totalMaxCostPkr.toLocaleString()}
            </Text>
          </View>

          <View style={styles.historyFooter}>
            <View style={styles.partCountBadge}>
              <Ionicons name="construct-outline" size={13} color={colors.info[300]} style={{ marginRight: 4 }} />
              <Text style={styles.partCountText} allowFontScaling={true} maxFontSizeMultiplier={1.5}>{item.lineItems.length} Part{item.lineItems.length > 1 ? 's' : ''} Assessed</Text>
            </View>
            <View style={{ flexDirection: 'row', alignItems: 'center' }}>
              <Text style={styles.viewDetailsText} allowFontScaling={true} maxFontSizeMultiplier={1.5}>View Report</Text>
              <Ionicons name="chevron-forward" size={16} color={colors.danger[500]} />
            </View>
          </View>
        </TouchableOpacity>

        <TouchableOpacity 
          style={styles.deleteReportIconBtn} 
          onPress={() => handleDeleteReport(item.id)} accessibilityRole="button"
         accessibilityLabel="Delete" hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}>
          <Ionicons name="trash-outline" size={18} color={colors.danger[400]} />
        </TouchableOpacity>
      </View>
    );
  };

  const renderDetailsTab = () => {
    if (isLoading) {
      return (
        <View style={styles.centerContainer}>
          <ActivityIndicator size="large" color={colors.danger[500]} />
          <Text style={styles.loadingText} allowFontScaling={true} maxFontSizeMultiplier={1.5}>Generating auto repair estimates...</Text>
        </View>
      );
    }

    if (!report) {
      return (
        <View style={styles.centerContainer}>
          <Ionicons name="receipt-outline" size={48} color={darkColors.textTertiary} style={{ marginBottom: 12 }} />
          <Text style={styles.emptyText} allowFontScaling={true} maxFontSizeMultiplier={1.5}>No cost report loaded. Check history to open past estimates.</Text>
        </View>
      );
    }

    // Helper to format source label for parts pricing transparency
    const getPartsSourceLabel = (source: string) => {
      switch (source) {
        case 'groq_ai':
          return 'Groq AI Market Intelligence';
        case 'gemini_ai_fallback':
        case 'gemini_ai':
          return 'Gemini AI Market Estimate';
        case 'pakwheels_scrape':
        case 'pakwheels':
          return 'Live PakWheels AutoStore Listings';
        case 'olx_scrape':
        case 'olx':
          return 'Live OLX Pakistan Listings';
        case 'fallback_default':
        default:
          return 'Generic Static Fallback Table';
      }
    };

    // Check if fallback default values were used in any line items
    const hasFallbackItems = report.lineItems.some(item => item.partsSource === 'fallback_default');

    return (
      <ScrollView style={styles.tabContent} contentContainerStyle={{ paddingBottom: 40 }}>
        {/* ── Total Estimate Card ── */}
        <View style={styles.totalCard}>
          <View style={{ flexDirection: 'row', alignItems: 'center', marginBottom: 8 }}>
            <Ionicons name="cash-outline" size={20} color={colors.danger[500]} style={{ marginRight: 8 }} />
            <Text style={styles.totalLabel} allowFontScaling={true} maxFontSizeMultiplier={1.5}>TOTAL ESTIMATED COST RANGE</Text>
          </View>
          <Text style={styles.totalValue} allowFontScaling={true} maxFontSizeMultiplier={1.5}>
            PKR {report.totalMinCostPkr.toLocaleString()} - {report.totalMaxCostPkr.toLocaleString()}
          </Text>
          {report.vehicle && (
            <View style={{ flexDirection: 'row', alignItems: 'center', marginTop: 8 }}>
              <Ionicons name="car-outline" size={16} color={darkColors.textSecondary} style={{ marginRight: 6 }} />
              <Text style={styles.vehicleSubText} allowFontScaling={true} maxFontSizeMultiplier={1.5}>
                {report.vehicle.year} {report.vehicle.make} {report.vehicle.model} ({report.vehicle.licensePlate.toUpperCase()})
              </Text>
            </View>
          )}
        </View>

        {/* ── Warning banner for Fallback estimates ── */}
        {hasFallbackItems && (
          <View style={styles.warningBanner}>
            <Ionicons name="information-circle-outline" size={20} color={colors.warning[500]} style={{ marginRight: 8 }} />
            <Text style={styles.warningText} allowFontScaling={true} maxFontSizeMultiplier={1.5}>
              Note: Certain parts are priced using static default averages because live marketplace listings and market fallback were unreachable.
            </Text>
          </View>
        )}

        {/* ── Line Items ── */}
        <View style={{ flexDirection: 'row', alignItems: 'center', marginTop: 24, marginBottom: 12 }}>
          <Ionicons name="construct-outline" size={20} color={colors.danger[500]} style={{ marginRight: 8 }} />
          <Text style={styles.sectionHeaderTitle} allowFontScaling={true} maxFontSizeMultiplier={1.5}>DAMAGED PARTS BREAKDOWN</Text>
        </View>
        {report.lineItems.map((item, index) => (
          <View key={index} style={styles.lineItemCard}>
            <View style={styles.itemHeader}>
              <Text style={styles.itemPartName} allowFontScaling={true} maxFontSizeMultiplier={1.5}>{getPartName(item.partTag)}</Text>
              <View style={[
                styles.badge, 
                { backgroundColor: item.action === 'repair' ? 'tints.successSubtle' : tints.dangerErrorBg }
              ]}>
                <Text style={[
                  styles.badgeText, 
                  { color: item.action === 'repair' ? colors.success[500] : colors.danger[500] }
                ]} allowFontScaling={true} maxFontSizeMultiplier={1.5}>
                  {item.action.toUpperCase()}
                </Text>
              </View>
            </View>

            <Text style={styles.itemSubText} allowFontScaling={true} maxFontSizeMultiplier={1.5}>Damage: {item.damageType.toUpperCase().replace('_', ' ')}</Text>

            <View style={styles.costDetailsBox}>
              <View style={styles.costRow}>
                <View style={{ flexDirection: 'row', alignItems: 'center' }}>
                  <Ionicons name="build-outline" size={15} color={darkColors.textSecondary} style={{ marginRight: 6 }} />
                  <Text style={styles.costLabel} allowFontScaling={true} maxFontSizeMultiplier={1.5}>Workshop Labor Cost</Text>
                </View>
                <Text style={styles.costVal} allowFontScaling={true} maxFontSizeMultiplier={1.5}>PKR {item.laborCost.min.toLocaleString()} - {item.laborCost.max.toLocaleString()}</Text>
              </View>

              <View style={styles.costRow}>
                <View style={{ flex: 1 }}>
                  <View style={{ flexDirection: 'row', alignItems: 'center' }}>
                    <Ionicons name="cube-outline" size={15} color={darkColors.textSecondary} style={{ marginRight: 6 }} />
                    <Text style={styles.costLabel} allowFontScaling={true} maxFontSizeMultiplier={1.5}>Spare Parts Price</Text>
                  </View>
                  <Text style={styles.partsSourceSubtext} allowFontScaling={true} maxFontSizeMultiplier={1.5}>
                    {item.action === 'repair' ? 'Repaired (No replacement part purchased)' : getPartsSourceLabel(item.partsSource)}
                  </Text>
                </View>
                <Text style={styles.costVal} allowFontScaling={true} maxFontSizeMultiplier={1.5}>
                  {item.action === 'repair'
                    ? 'PKR 0'
                    : `PKR ${item.partsCost.min.toLocaleString()} - ${item.partsCost.max.toLocaleString()}`}
                </Text>
              </View>

              <View style={[styles.costRow, styles.totalRow]}>
                <Text style={styles.totalRowLabel} allowFontScaling={true} maxFontSizeMultiplier={1.5}>Estimated Total</Text>
                <Text style={styles.totalRowVal} allowFontScaling={true} maxFontSizeMultiplier={1.5}>PKR {item.lineTotal.min.toLocaleString()} - {item.lineTotal.max.toLocaleString()}</Text>
              </View>
            </View>
          </View>
        ))}

        {/* ── Share Report Button ── */}
        <TouchableOpacity 
          style={styles.shareBtn} 
          onPress={handleShareReport}
          disabled={isSharing} accessibilityRole="button"
        >
          {isSharing ? (
            <ActivityIndicator size="small" color={darkColors.text} />
          ) : (
            <View style={{ flexDirection: 'row', alignItems: 'center' }}>
              <Ionicons name="share-social-outline" size={20} color={darkColors.text} style={{ marginRight: 8 }} />
              <Text style={styles.shareBtnText} allowFontScaling={true} maxFontSizeMultiplier={1.5}>Share Breakdown Report (PDF)</Text>
            </View>
          )}
        </TouchableOpacity>
      </ScrollView>
    );
  };

  return (
    <SafeAreaView style={styles.container} edges={['top', 'left', 'right']}>
      <StatusBar barStyle="light-content" backgroundColor={darkColors.background} />
      {/* ── Header bar ── */}
      <View style={styles.headerBar}>
        <TouchableOpacity 
          onPress={() => {
            if (navigation.canGoBack()) {
              navigation.goBack();
            } else {
              navigation.navigate('Home');
            }
          }}
          style={styles.backBtn}
          hitSlop={{ top: 12, bottom: 12, left: 12, right: 12 }} accessibilityRole="button"
         accessibilityLabel="Back">
          <Ionicons name="arrow-back" size={24} color={darkColors.text} />
        </TouchableOpacity>
        <Text style={styles.headerBarTitle} allowFontScaling={true} maxFontSizeMultiplier={1.5}>Repair Estimation</Text>
        <View style={{ width: 24 }} />
      </View>

      {/* ── Segment controls ── */}
      <View style={styles.segmentedHeader}>
        <TouchableOpacity
          style={[styles.segmentBtn, activeSegment === 'details' && styles.segmentBtnActive]}
          onPress={() => setActiveSegment('details')} accessibilityRole="button"
        >
          <Ionicons name="document-text-outline" size={16} color={activeSegment === 'details' ? colors.danger[500] : darkColors.textTertiary} style={{ marginRight: 6 }} />
          <Text style={[styles.segmentBtnText, activeSegment === 'details' && styles.segmentBtnTextActive]} allowFontScaling={true} maxFontSizeMultiplier={1.5}>
            Estimate Report
          </Text>
        </TouchableOpacity>

        <TouchableOpacity
          style={[styles.segmentBtn, activeSegment === 'history' && styles.segmentBtnActive]}
          onPress={() => setActiveSegment('history')} accessibilityRole="button"
        >
          <Ionicons name="folder-open-outline" size={16} color={activeSegment === 'history' ? colors.danger[500] : darkColors.textTertiary} style={{ marginRight: 6 }} />
          <Text style={[styles.segmentBtnText, activeSegment === 'history' && styles.segmentBtnTextActive]} allowFontScaling={true} maxFontSizeMultiplier={1.5}>
            Reports History
          </Text>
        </TouchableOpacity>
      </View>

      {/* ── Error display ── */}
      {errorMsg && (
        <View style={styles.errorBanner}>
          <Ionicons name="warning-outline" size={20} color={colors.danger[400]} style={{ marginRight: 8 }} />
          <Text style={styles.errorText} allowFontScaling={true} maxFontSizeMultiplier={1.5}>{errorMsg}</Text>
        </View>
      )}

      {/* ── Content ── */}
      {activeSegment === 'details' ? (
        renderDetailsTab()
      ) : (
        <FlatList
          data={history}
          keyExtractor={(item) => item.id}
          renderItem={renderHistoryCard}
          contentContainerStyle={styles.historyListContent}
          onRefresh={fetchHistory}
          refreshing={historyLoading}
          ListEmptyComponent={
            !historyLoading ? (
              <View style={styles.centerContainer}>
                <Ionicons name="folder-open-outline" size={48} color={darkColors.textTertiary} style={{ marginBottom: 12 }} />
                <Text style={styles.emptyText} allowFontScaling={true} maxFontSizeMultiplier={1.5}>No repair estimates generated yet.</Text>
              </View>
            ) : null
          }
        />
      )}

      {/* Phase 8: ConfirmDialog replaces destructive Alert.alert */}
      <ConfirmDialog
        visible={deleteDialogVisible}
        title="Confirm Delete"
        description="Are you sure you want to delete this repair cost estimation report?"
        confirmLabel="Delete"
        cancelLabel="Cancel"
        variant="danger"
        onConfirm={handleConfirmDeleteReport}
        onCancel={() => { setDeleteDialogVisible(false); setPendingDeleteId(null); }}
      />
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: darkColors.background,
  },
  headerBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingVertical: 14,
    backgroundColor: tints.glassCard,
    borderBottomWidth: 1,
    borderBottomColor: tints.whiteBorder,
  },
  backBtn: {
    padding: 4,
  },
  headerBarTitle: {
    color: darkColors.text,
    fontSize: 18,
    fontWeight: '700',
  },
  segmentedHeader: {
    flexDirection: 'row',
    backgroundColor: tints.glassCard,
    marginHorizontal: 16,
    marginTop: 12,
    borderRadius: 12,
    padding: 4,
    borderWidth: 1,
    borderColor: tints.whiteBorder,
  },
  segmentBtn: {
    flex: 1,
    paddingVertical: 10,
    alignItems: 'center',
    borderRadius: 10,
  },
  segmentBtnActive: {
    backgroundColor: colors.danger[500],
    shadowColor: colors.danger[500],
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.3,
    shadowRadius: 8,
    elevation: 4,
  },
  segmentBtnText: {
    color: darkColors.textTertiary,
    fontSize: 14,
    fontWeight: '600',
  },
  segmentBtnTextActive: {
    color: darkColors.text,
  },
  tabContent: {
    flex: 1,
    paddingTop: 16,
    paddingHorizontal: 16,
  },
  centerContainer: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    paddingTop: 100,
  },
  loadingText: {
    color: darkColors.textSecondary,
    marginTop: 16,
    fontSize: 14,
  },
  emptyEmoji: {
    fontSize: 48,
    marginBottom: 12,
  },
  emptyText: {
    color: darkColors.textTertiary,
    marginTop: 0,
    fontSize: 14,
    textAlign: 'center',
    paddingHorizontal: 20,
  },
  totalCard: {
    backgroundColor: tints.dangerLight,
    borderRadius: 16,
    padding: 24,
    alignItems: 'center',
    borderWidth: 1,
    borderColor: tints.dangerMedium,
    shadowColor: colors.danger[500],
    shadowOffset: { width: 0, height: 6 },
    shadowOpacity: 0.25,
    shadowRadius: 12,
    elevation: 6,
    marginBottom: 16,
  },
  totalLabel: {
    color: darkColors.textSecondary,
    fontSize: 11,
    fontWeight: '700',
    letterSpacing: 1.5,
    marginBottom: 8,
  },
  totalValue: {
    color: darkColors.text,
    fontSize: 22,
    fontWeight: '700',
  },
  vehicleSubText: {
    color: darkColors.textSecondary,
    fontSize: 12,
    marginTop: 12,
  },
  warningBanner: {
    backgroundColor: tints.warningSubtle,
    borderRadius: 10,
    padding: 12,
    flexDirection: 'row',
    alignItems: 'flex-start',
    marginBottom: 16,
    borderWidth: 1,
    borderColor: tints.warningMedium,
  },
  warningEmoji: {
    fontSize: 16,
    marginRight: 8,
    marginTop: 1,
  },
  warningText: {
    color: colors.warning[400],
    fontSize: 12,
    flex: 1,
    lineHeight: 16,
  },
  sectionHeaderTitle: {
    color: darkColors.textSecondary,
    fontSize: 12,
    fontWeight: '700',
    letterSpacing: 1,
    marginBottom: 12,
    marginTop: 8,
  },
  lineItemCard: {
    backgroundColor: tints.glassCard,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: tints.whiteBorder,
    padding: 16,
    marginBottom: 12,
    shadowColor: darkColors.background,
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.15,
    shadowRadius: 8,
    elevation: 2,
  },
  itemHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 6,
  },
  itemPartName: {
    color: darkColors.text,
    fontSize: 15,
    fontWeight: '700',
  },
  badge: {
    paddingVertical: 3,
    paddingHorizontal: 10,
    borderRadius: 8,
  },
  badgeText: {
    fontSize: 10,
    fontWeight: '700',
  },
  itemSubText: {
    color: darkColors.textSecondary,
    fontSize: 12,
    marginBottom: 12,
  },
  costDetailsBox: {
    backgroundColor: tints.overlayLight,
    borderRadius: 10,
    padding: 12,
    borderWidth: 1,
    borderColor: tints.whiteSubtle,
  },
  costRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    paddingVertical: 6,
  },
  costLabel: {
    color: darkColors.textTertiary,
    fontSize: 12,
  },
  costVal: {
    color: darkColors.textSecondary,
    fontSize: 12,
  },
  totalRow: {
    borderTopWidth: 1,
    borderTopColor: tints.whiteBorder,
    marginTop: 6,
    paddingTop: 8,
  },
  totalRowLabel: {
    color: darkColors.text,
    fontSize: 13,
    fontWeight: '700',
  },
  totalRowVal: {
    color: colors.danger[500],
    fontSize: 14,
    fontWeight: '700',
  },
  shareBtn: {
    backgroundColor: tints.successSubtle,
    borderColor: tints.successMedium,
    borderWidth: 1,
    height: 52,
    borderRadius: 12,
    justifyContent: 'center',
    alignItems: 'center',
    marginTop: 16,
    marginBottom: 32,
  },
  shareBtnText: {
    color: colors.success[500],
    fontSize: 15,
    fontWeight: '700',
  },
  errorBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: tints.dangerErrorBg,
    marginHorizontal: 16,
    marginTop: 12,
    padding: 12,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: tints.dangerErrorBorder,
  },
  errorEmoji: {
    fontSize: 16,
    marginRight: 8,
  },
  errorText: {
    color: colors.danger[300],
    fontSize: 13,
    flex: 1,
  },
  historyListContent: {
    padding: 16,
  },
  historyCardContainer: {
    flexDirection: 'row',
    alignItems: 'center',
    marginBottom: 12,
  },
  historyCardMain: {
    flex: 1,
    backgroundColor: tints.glassCard,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: tints.whiteBorder,
    padding: 16,
    shadowColor: darkColors.background,
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.15,
    shadowRadius: 8,
    elevation: 2,
  },
  historyCardHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 10,
  },
  historyCarName: {
    color: darkColors.text,
    fontSize: 14,
    fontWeight: '700',
  },
  historyDateText: {
    color: darkColors.textTertiary,
    fontSize: 11,
  },
  historyCostBlock: {
    marginVertical: 4,
  },
  historyCostLabel: {
    color: darkColors.textSecondary,
    fontSize: 10,
    fontWeight: '600',
    letterSpacing: 1,
  },
  historyCostText: {
    color: colors.danger[500],
    fontSize: 16,
    fontWeight: '700',
    marginTop: 2,
  },
  historyFooter: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginTop: 10,
    paddingTop: 10,
    borderTopWidth: 1,
    borderTopColor: tints.whiteSubtle,
  },
  partCountBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: tints.infoSubtle,
    paddingVertical: 3,
    paddingHorizontal: 8,
    borderRadius: 8,
  },
  partCountText: {
    color: colors.info[300],
    fontSize: 11,
    fontWeight: '600',
  },
  viewDetailsText: {
    color: colors.danger[500],
    fontSize: 12,
    fontWeight: '700',
    marginRight: 2,
  },
  deleteReportIconBtn: {
    padding: 12,
    marginLeft: 8,
    backgroundColor: tints.dangerErrorBg,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: tints.dangerErrorBorder,
  },
  vehicleInfoChip: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: tints.whiteSubtle,
    paddingVertical: 4,
    paddingHorizontal: 12,
    borderRadius: 12,
    marginTop: 10,
    borderWidth: 1,
    borderColor: tints.whiteBorder,
  },
  emptySubText: {
    color: darkColors.textSecondary,
    fontSize: 12,
    textAlign: 'center',
    marginTop: 6,
    paddingHorizontal: 30,
  },
  partsSourceSubtext: {
    color: colors.info[300],
    fontSize: 11,
    marginTop: 2,
    fontWeight: '500',
  },
  historyItemsText: {
    color: darkColors.textSecondary,
    fontSize: 12,
  },
});