import { PortalLink } from '../product/PortalLink';
import { AutocalibrateWorkspace, type AutocalibrateWorkspaceProps } from './AutocalibrateWorkspace';

export function AutocalibratePage(props: Omit<AutocalibrateWorkspaceProps, 'scope' | 'headingLevel'> & {error?: string | null; notice?: string | null; systemName?: string; onBackToSettings?: () => void}) {
  const {error, notice, systemName, onBackToSettings, ...workspace} = props;
  return <section className="px-page ac-page" aria-label="Autopair">
    {onBackToSettings
      ? <button type="button" className="px-home-button" onClick={onBackToSettings}>← Settings</button>
      : <PortalLink className="px-home-button" to={{view: 'home'}}>← Home</PortalLink>}
    {systemName ? <p className="px-subtitle">{systemName}</p> : null}
    {error ? <p className="settings-error-line" role="alert">{error}</p> : null}
    {notice ? <p className="settings-muted" role="status">{notice}</p> : null}
    <AutocalibrateWorkspace {...workspace} scope="installation" headingLevel={1} />
  </section>;
}
