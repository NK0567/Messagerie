import { Injectable } from '@nestjs/common';

@Injectable()
export class ConfigCache {
  invalidate(): void {
    // Mis en oeuvre a l'etape 9. Pour l'instant, aucun cache a invalider.
  }
}
