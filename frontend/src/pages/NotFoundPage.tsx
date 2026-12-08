import { Link } from 'react-router-dom';
import { Compass } from 'lucide-react';
import { Button, EmptyState, PageHeader } from '@/components/ui';

export function NotFoundPage() {
  return (
    <div>
      <PageHeader title="Page not found" description="The page you requested does not exist in this workspace." />
      <div className="surface">
        <EmptyState
          title="Nothing here"
          description="Check the address or return to your dashboard."
          icon={Compass}
          action={
            <Link to="/">
              <Button>Back to dashboard</Button>
            </Link>
          }
        />
      </div>
    </div>
  );
}
