import { forwardRef, useEffect, useImperativeHandle, useState } from "react";
import { emailPotAlerts, emailsPotAlerts, loadEmailPreference, type NotificationPreference } from "../accountClient";
import { supabase } from "../supabase";
import "./moisture.css";

type Rule = { min: number; max: number; enabled: boolean; version: string };
export type AlertDraft = { enabled: boolean; bounds: { min: string; max: string } | null };
export type AlertEditor = {
  snapshot: () => AlertDraft;
  restore: (draft: AlertDraft) => void;
  validate: () => string | null;
  save: (id: string) => Promise<void>;
};
type Props = {
  projectId: string;
  deviceId: string;
  /** Where this person's alerts are sent: their sign-in address. */
  email: string;
  experimentId?: string;
  targets: number[];
};

/** An experiment's moisture range, and this person's email when a pot leaves it. */
export const MoistureAlerts = forwardRef<AlertEditor, Props>(
  function MoistureAlerts({ projectId, deviceId, email, experimentId, targets }, ref) {
    const [saved, setSaved] = useState<Rule | null>(null);
    const [ready, setReady] = useState(!experimentId);
    const [failed, setFailed] = useState(false);
    const [revision, setRevision] = useState(0);
    const [enabled, setEnabled] = useState(false);
    const [bounds, setBounds] = useState<{ min: string; max: string } | null>(null);
    // This person's own email setting for the project. Null until it has been read.
    const [mine, setMine] = useState<{ on: boolean; preference: NotificationPreference | null } | null>(null);
    const [busy, setBusy] = useState(false);
    const [feedback, setFeedback] = useState("");
    const low = targets.length ? Math.max(0, Math.min(...targets) - 5) : 20;
    const high = targets.length ? Math.min(100, Math.max(...targets) + 5) : 40;
    const values = bounds ?? { min: String(low), max: String(high) };
    useEffect(() => {
      if (!experimentId) return;
      let active = true;
      setReady(false);
      setFailed(false);
      void supabase
        .rpc("experiment_moisture_alerts", { eid: experimentId })
        .then(({ data, error }) => {
          if (!active) return;
          if (error) {
            setFailed(true);
            return;
          }
          const rule = (data as { rule: Rule | null }).rule;
          setSaved(rule);
          setEnabled(rule?.enabled ?? false);
          if (rule) setBounds({ min: String(rule.min), max: String(rule.max) });
          setReady(true);
        });
      return () => {
        active = false;
      };
    }, [experimentId, revision]);
    useEffect(() => {
      let active = true;
      setMine(null);
      void loadEmailPreference(projectId)
        .then((preference) => {
          if (active) setMine({ on: emailsPotAlerts(preference, email), preference });
        })
        .catch(() => {});
      return () => {
        active = false;
      };
    }, [projectId, email, revision]);
    const changed =
      enabled !== Boolean(saved?.enabled) ||
      (enabled && (Number(values.min) !== saved?.min || Number(values.max) !== saved?.max));
    function validate() {
      if (
        enabled &&
        (!values.min.trim() ||
          !values.max.trim() ||
          !Number.isFinite(Number(values.min)) ||
          !Number.isFinite(Number(values.max)) ||
          Number(values.min) < 0 ||
          Number(values.max) > 100 ||
          Number(values.min) >= Number(values.max))
      )
        return "Enter a minimum below the maximum, from 0 to 100% VWC.";
      return null;
    }
    async function emailMe() {
      if (mine?.on) return;
      // Read again when the first read failed, so their other email choices are kept.
      const preference = mine ? mine.preference : await loadEmailPreference(projectId);
      setMine({ on: true, preference: await emailPotAlerts(projectId, email, preference) });
    }
    async function save(id: string) {
      if (!changed) return;
      const invalid = validate();
      if (invalid) throw new Error(invalid);
      const { data, error } = await supabase.rpc("save_experiment_moisture_alerts", {
        eid: id,
        device: deviceId,
        write_rule: true,
        active: enabled,
        low: enabled ? Number(values.min) : (saved?.min ?? low),
        high: enabled ? Number(values.max) : (saved?.max ?? high),
        expected_version: saved?.version ?? null,
        follow: null,
      });
      if (error) throw new Error(error.message);
      setSaved((data as { rule: Rule | null }).rule);
      if (enabled) await emailMe();
      setFeedback("Saved");
    }
    useImperativeHandle(ref, () => ({
      validate,
      save,
      snapshot: () => ({ enabled, bounds }),
      restore: (draft) => {
        setEnabled(draft.enabled);
        setBounds(draft.bounds);
      },
    }));
    const act = async (step: () => Promise<void>) => {
      setBusy(true);
      setFeedback("");
      try {
        await step();
      } catch (e) {
        setFeedback(e instanceof Error ? e.message : "Could not save alerts.");
      } finally {
        setBusy(false);
      }
    };
    // Saving turns this person's email on, so a change that is about to be saved already shows the address.
    const who = !enabled ? null
      : changed || !experimentId || mine?.on ? <span>{email}</span>
      : mine ? <button type="button" className="xb-link" onClick={() => void act(emailMe)}>Email {email}</button>
      : null;
    const saveButton = experimentId && changed
      ? <button type="button" className="xb-link" onClick={() => void act(() => save(experimentId))}>Save alerts</button>
      : null;
    return (
      <section className="xb-extra moisture-alerts" aria-label="Email alerts">
        {failed ? (
          <p role="alert">
            Alerts unavailable{" "}
            <button type="button" className="xb-link" onClick={() => setRevision((x) => x + 1)}>
              Retry
            </button>
          </p>
        ) : null}
        <fieldset disabled={!ready || busy}>
          <div className="xb-extra-row">
            <label className="xb-check">
              <input
                type="checkbox"
                checked={enabled}
                onChange={(e) => {
                  setEnabled(e.target.checked);
                  setFeedback("");
                }}
              />
              Email alerts
            </label>
            {enabled && (
              <div className="moisture-bounds">
                {(["min", "max"] as const).map((key) => (
                  <label key={key}>
                    {key === "min" ? "Min" : "Max"}
                    <input
                      type="number"
                      step="any"
                      min="0"
                      max="100"
                      aria-label={`${key === "min" ? "Min" : "Max"} VWC (%)`}
                      value={values[key]}
                      onChange={(e) => {
                        setBounds({ ...values, [key]: e.target.value });
                        setFeedback("");
                      }}
                    />
                  </label>
                ))}
                <span>% VWC</span>
              </div>
            )}
          </div>
          {(who || saveButton || feedback) && (
            <div className="xb-extra-row">
              {who ?? <span />}
              <span className="xb-extra-tools">
                {feedback ? <span role="status">{feedback}</span> : null}
                {saveButton}
              </span>
            </div>
          )}
        </fieldset>
      </section>
    );
  },
);
