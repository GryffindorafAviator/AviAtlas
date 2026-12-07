import { Compass } from 'lucide-react';
import { Link } from 'react-router';
import { Button } from '@/components/ui/button';
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty';
import { useTitle } from '@/hooks/use-title';

export function NotFoundPage() {
  useTitle('Page not found');
  return (
    <div className="p-4 md:p-6"><Empty className="min-h-[60svh] border">
      <EmptyHeader>
        <EmptyMedia variant="icon"><Compass /></EmptyMedia>
        <EmptyTitle>Page not found</EmptyTitle>
        <EmptyDescription>This address doesn’t match any page in AviAtlas.</EmptyDescription>
      </EmptyHeader>
      <EmptyContent><Button asChild variant="outline"><Link to="/library">Go to Library</Link></Button></EmptyContent>
    </Empty></div>
  );
}
