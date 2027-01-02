import { Injectable, ServiceUnavailableException } from '@nestjs/common';
import { DataSource } from 'typeorm';

@Injectable()
export class HealthService {
    constructor(private readonly dataSource: DataSource){}

    // A hung database connection used to make /health and /health/ready hang with it, so the
    // container healthcheck timed out instead of getting a clear "down" answer.
    private async checkDatabase(timeoutMs = 3000): Promise<boolean>{
        let timer: NodeJS.Timeout | undefined;
        try{
            await Promise.race([
                this.dataSource.query('SELECT 1'),
                new Promise((_, reject) => {
                    timer = setTimeout(() => reject(new Error('Database health check timed out')), timeoutMs);
                }),
            ]);
            return true;
        }
        catch{
            return false;
        }
        finally{
            if(timer) clearTimeout(timer);
        }
    }
   
    live(){
        return {
            status: 'ok'
        };
    }

    
    async ready(){
        const databaseUp = await this.checkDatabase();

        if(!databaseUp){
            throw new ServiceUnavailableException({
                status: 'error',
                database: 'down'
            });
        }

        return {
            status: 'ok',
            database: 'up'
        };
    }

   
    async health(){
        const databaseUp = await this.checkDatabase();

        return {
            status: databaseUp ? 'ok' : 'error',
            database: databaseUp ? 'up' : 'down',
            uptime: process.uptime(),
            timestamp: new Date()
        };
    }

    
}