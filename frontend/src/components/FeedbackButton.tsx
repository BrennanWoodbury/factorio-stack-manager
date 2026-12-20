import { useState } from 'react';
import BugReport from '@mui/icons-material/BugReport';
import FeedbackIcon from '@mui/icons-material/FeedbackOutlined';
import Lightbulb from '@mui/icons-material/Lightbulb';
import SupportAgent from '@mui/icons-material/SupportAgent';
import { Button } from './Button';
import { ChoiceCards } from './ChoiceCards';
import { Modal } from './Modal';
import { t } from '../i18n';

/**
 * The address of one of the forms in .github/ISSUE_TEMPLATE. `version` fills in the form's
 * app-version field, so only give it for a form that has one.
 */
function formUrl(template: string, version?: string): string {
  const url = new URL('https://github.com/BrennanWoodbury/factorio-stack-manager/issues/new');
  url.searchParams.set('template', template);
  if (version) url.searchParams.set('app-version', version);
  return url.href;
}

/**
 * The top bar's Feedback button, an icon like the FSM Settings gear beside it. Its popup says
 * what each of GitHub's forms is for and opens the one picked, with the running version filled in.
 */
export function FeedbackButton({ version }: { version?: string }) {
  const [open, setOpen] = useState(false);
  const close = () => setOpen(false);

  return (
    <>
      <Button
        variant="ghost"
        iconOnly
        icon={<FeedbackIcon fontSize="small" />}
        aria-label={t('feedback.feedback')}
        title={t('feedback.tooltip')}
        onClick={() => setOpen(true)}
      />
      {open && (
        <Modal title={t('feedback.title')} size="large" onClose={close} actions={<Button variant="ghost" onClick={close}>{t('feedback.close')}</Button>}>
          <p className="mt-0 mb-16">{t('feedback.intro')}</p>
          <ChoiceCards choices={[
            { key: 'problem', icon: <BugReport fontSize="inherit" />, title: t('feedback.problem'), blurb: t('feedback.problem_blurb'),
              href: formUrl('bug-report.yml', version), onPick: close },
            { key: 'idea', icon: <Lightbulb fontSize="inherit" />, title: t('feedback.idea'), blurb: t('feedback.idea_blurb'),
              href: formUrl('feature-request.yml'), onPick: close },
            { key: 'unraid', icon: <SupportAgent fontSize="inherit" />, title: t('feedback.unraid'), blurb: t('feedback.unraid_blurb'),
              href: formUrl('unraid-support.yml', version), onPick: close },
          ]} />
          <p className="small muted mt-16 mb-0">{t('feedback.note')}</p>
        </Modal>
      )}
    </>
  );
}
