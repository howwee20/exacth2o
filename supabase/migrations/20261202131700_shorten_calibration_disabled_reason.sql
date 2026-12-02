-- Copy only. The reason a machine gives for calibration being off is shown in the portal as a
-- short label. This shortens the sentence seeded by 20261202023000_machine_installations.sql.
-- It matches on that exact text, not on a machine: a reason someone has since written by hand,
-- and every other setting, is left as it is. Forward-only and safe to run again.
update public.machine_installations
set disabled_reason = 'Calibration is not set up on this system',
    updated_at = now()
where disabled_reason = 'Walker Pi records sensors only. Calibration needs the ExactH2O controller service on this Pi and its valve routes confirmed.';
