import SalesPipelineView from "./SalesPipelineView";
import { previewCrmStore, previewUserId } from "./crmFixtureStore";

/**
 * The sales pipeline on sample leads, with no backend: `VITE_CRM_PREVIEW=true` in a development
 * server only. Sales & support imports this file behind that check, so neither it nor the samples
 * are part of a release build.
 */
export default function PipelinePreview({ onBack }: { onBack: () => void }) {
  return <SalesPipelineView store={previewCrmStore()} userId={previewUserId} onBack={onBack} allowAsOf />;
}
